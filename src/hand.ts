// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

/**
 * Plays the hand's plans (motion.ts) in one tab with the debugger: the page scrolls to the element in
 * eased wheel steps, the helper's pointer travels to it on a curve, rests, presses; typing goes key by key. Every
 * event is the browser's own input, so pages react as they do to a person.
 */
import { aim, press, random, scrollNeeded, scrollSteps, seedOf, travel, typing, type Box, type Pt, type Speed, type View } from './motion.ts';
import { POINTER } from './pointer.ts';

export type Cdp = <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** Where an element is, the window's size, and the box that scrolls it (the window itself when null). */
interface Where {
  box: Box;
  view: View;
  scroller: Box | null;
}

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' }
};
export const STOPPED = 'Stopped: they pressed Stop. Do nothing more in their browser until they say so.';

/** The person clicked or typed in the helper's tab themselves. */
export class TakenOver extends Error {
  constructor() {
    super('They’ve taken over in that tab: they clicked or typed there themselves. Stop and ask what they’d like; the tab is theirs until they write to you again.');
  }
}

export const KEY_NAMES = Object.keys(KEYS).filter((k) => k !== 'Backspace');

export class Hand {
  /** Where the pointer is: it comes in from the top of the page the first time. */
  private at: Pt | null = null;
  private reduced = false;
  /** Stop was pressed: the next step throws, and the action ends where it is. */
  private stopped = false;
  private steps = 0;

  constructor(
    private readonly cdp: Cdp,
    public speed: Speed = 'quick'
  ) {}

  private async evaluate<T>(expression: string): Promise<T> {
    const r = await this.cdp<{ result: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'The page refused.');
    return r.result.value as T;
  }

  /** The pointer is drawn (again, after a page loads), with the helper's face. */
  async ensure(who: { name?: string; picture?: string }) {
    const has = await this.evaluate<boolean>(`!!window[Symbol.for('hasso.hand')]`);
    if (has) return;
    const r = await this.evaluate<{ reduced: boolean }>(`(${POINTER})(${JSON.stringify({ name: who.name ?? '', picture: who.picture ?? '' })})`);
    this.reduced = !!r?.reduced;
  }

  /**
   * An action begins: the hand is the helper's, unless the person has taken over this tab (then it throws, and the
   * tab waits for them). `fresh` clears an earlier take-over: they wrote to the helper since.
   */
  async begin(fresh: boolean) {
    this.stopped = false;
    this.steps = 0;
    const took = await this.evaluate<boolean>(`(() => { const h = window[Symbol.for('hasso.hand')]; if (!h) return false; if (${fresh}) h.tookOver = false; h.acting = !h.tookOver; return h.tookOver; })()`).catch(() => false);
    if (took) throw new TakenOver();
  }
  end() {
    void this.cdp('Runtime.evaluate', { expression: `(() => { const h = window[Symbol.for('hasso.hand')]; if (h) h.acting = false; })()` }).catch(() => {});
  }
  stop() {
    this.stopped = true;
  }
  get wasStopped() {
    return this.stopped;
  }
  /** Between steps: stopped, or the person took over (looked at every few steps). */
  private async check() {
    if (this.stopped) throw new Error(STOPPED);
    if (++this.steps % 8) return;
    const took = await this.evaluate<boolean>(`!!window[Symbol.for('hasso.hand')]?.tookOver`).catch(() => false);
    if (took) throw new TakenOver();
  }

  private draw(p: Pt) {
    // Not awaited: the pointer follows the events, a frame behind at most.
    void this.cdp('Runtime.evaluate', { expression: `window[Symbol.for('hasso.hand')]?.move(${p.x}, ${p.y})` }).catch(() => {});
  }

  /** The element numbered n: where it is and what scrolls it. Null when the page no longer has it. */
  where(n: number): Promise<Where | null> {
    return this.evaluate<Where | null>(`(() => {
      const el = document.querySelector('[data-hasso="${Math.floor(n)}"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      let s = el.parentElement, scroller = null;
      while (s && s !== document.body && s !== document.documentElement) {
        const st = getComputedStyle(s);
        if (/(auto|scroll)/.test(st.overflowY + st.overflowX) && (s.scrollHeight > s.clientHeight + 4 || s.scrollWidth > s.clientWidth + 4)) {
          const b = s.getBoundingClientRect();
          scroller = { x: b.x, y: b.y, width: b.width, height: b.height };
          break;
        }
        s = s.parentElement;
      }
      return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, view: { width: innerWidth, height: innerHeight }, scroller };
    })()`);
  }

  private start(view: View): Pt {
    return this.at ?? { x: Math.round(view.width * 0.5), y: 2 };
  }

  /** The pointer travels to a point, passing over things on the way, as a hand does. */
  async travelTo(to: Pt, width: number, view: View, seed: string) {
    const from = this.start(view);
    const r = random(seedOf(seed));
    const steps = this.reduced ? [{ ...to, wait: 0 }] : travel(from, to, width, view, this.speed, r);
    for (const s of steps) {
      await this.check();
      const t = Date.now();
      this.draw(s);
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.x, y: s.y, buttons: 0 });
      await sleep(s.wait - (Date.now() - t));
    }
    this.at = to;
  }

  /** Wheel steps where the pointer is (inside the box that scrolls, when there is one). */
  async wheel(dx: number, dy: number, view: View, inside: Box | null, seed: string) {
    const area = inside ?? { x: 0, y: 0, width: view.width, height: view.height };
    const here = this.start(view);
    const within = here.x > area.x + 4 && here.x < area.x + area.width - 4 && here.y > area.y + 4 && here.y < area.y + area.height - 4;
    if (!within) {
      const spot = { x: Math.round(area.x + area.width * 0.5), y: Math.round(area.y + Math.min(area.height * 0.5, view.height * 0.5)) };
      await this.travelTo(spot, Math.min(area.width, 200), view, `${seed} to scroll`);
    }
    const p = this.at!;
    const r = random(seedOf(`${seed} wheel`));
    const steps = scrollSteps(dy || dx, this.speed, r);
    for (const s of steps) {
      await this.check();
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: dx ? s.delta : 0, deltaY: dy ? s.delta : 0 });
      await sleep(this.reduced ? 0 : s.wait);
    }
  }

  /** Scrolls until the element sits well in view; false when the page won't bring it any nearer. */
  async bringIntoView(n: number): Promise<Where | null> {
    let w = await this.where(n);
    for (let round = 0; w && round < 4; round++) {
      const need = scrollNeeded(w.box, w.view);
      if (!need) return w;
      await this.wheel(0, need, w.view, w.scroller, `scroll ${n} ${round}`);
      await sleep(180);
      const next = await this.where(n);
      if (!next || Math.abs(next.box.y - w.box.y) < 2) return next;
      w = next;
    }
    return w;
  }

  /**
   * What's really at a point: null when it's the element (or its label), else a few words on what covers it (a
   * cookie notice, a dialog), so the model can close it first.
   */
  covered(n: number, p: Pt): Promise<string | null> {
    return this.evaluate<string | null>(`(() => {
      const el = document.querySelector('[data-hasso="${Math.floor(n)}"]');
      const h = document.elementFromPoint(${p.x}, ${p.y});
      if (!el || !h) return null;
      if (el === h || el.contains(h)) return null;
      if (h.tagName === 'LABEL' && h.control === el) return null;
      if (el.labels && [...el.labels].some((l) => l.contains(h))) return null;
      const box = h.closest('[role="dialog"], dialog, [aria-modal="true"], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i]') || h;
      const words = (box.getAttribute('aria-label') || box.innerText || box.tagName).replace(/\\s+/g, ' ').trim().slice(0, 80);
      return words || 'something on the page';
    })()`);
  }

  /** A click on the element numbered n: into view, travel, rest, press, release. */
  async click(n: number, count = 1): Promise<{ covered?: string; gone?: boolean }> {
    const w = await this.bringIntoView(n);
    if (!w) return { gone: true };
    const r = random(seedOf(`click ${n}`));
    const to = aim(w.box, w.view, r);
    const cover = await this.covered(n, to);
    if (cover) return { covered: cover };
    await this.travelTo(to, w.box.width, w.view, `click ${n}`);
    const { settle, hold } = press(this.speed, r);
    await sleep(this.reduced ? 0 : settle);
    await this.check();
    void this.cdp('Runtime.evaluate', { expression: `window[Symbol.for('hasso.hand')]?.press(${to.x}, ${to.y})` }).catch(() => {});
    for (let c = 1; c <= count; c++) {
      await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: to.x, y: to.y, button: 'left', buttons: 1, clickCount: c });
      await sleep(hold);
      await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: c });
      if (c < count) await sleep(60);
    }
    return {};
  }

  /** The pointer rests on the element without pressing (a list's choice is made in the page, not in its popup). */
  async hover(n: number): Promise<boolean> {
    const w = await this.bringIntoView(n);
    if (!w) return false;
    const to = aim(w.box, w.view, random(seedOf(`hover ${n}`)));
    await this.travelTo(to, w.box.width, w.view, `hover ${n}`);
    return true;
  }

  async key(name: string) {
    const k = KEYS[name];
    if (!k) throw new Error(`No key "${name}". Use one of: ${KEY_NAMES.join(', ')}.`);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
    await this.cdp('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Types into the focused field, key by key; long text puts the rest in at once after its first words. */
  async type(text: string, seed: string) {
    const plan = typing(text, this.speed, random(seedOf(seed)));
    for (let i = 0; i < plan.keys.length; i++) {
      await this.check();
      await sleep(this.reduced ? 0 : plan.waits[i]);
      const ch = plan.keys[i];
      if (ch === '\n') {
        await this.cdp('Input.insertText', { text: '\n' });
        continue;
      }
      await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    if (plan.rest) await this.cdp('Input.insertText', { text: plan.rest });
  }
}
