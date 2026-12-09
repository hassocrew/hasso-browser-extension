// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

/**
 * The helper's pointer, drawn in the page: the debugger's input doesn't move the system's mouse, and the person
 * should see where their helper is. An arrow with the helper's picture in a small circle beside it,
 * in a closed shadow root above the page, never catching a click. It fades when the helper is still.
 *
 * Sent to the page as its source (Runtime.evaluate), so it's a plain self-contained function. It answers whether the
 * person asked their system for less motion.
 */
export const POINTER = `function (who) {
  const KEY = Symbol.for('hasso.hand');
  if (window[KEY]) return { reduced: window[KEY].reduced };
  const host = document.createElement('hasso-hand');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  const rules = [
    ':host { all: initial; }',
    '.hand { position: fixed; left: 0; top: 0; transform: translate(-100px, -100px); opacity: 0; transition: opacity 300ms ease; will-change: transform; }',
    '.hand.on { opacity: 1; }',
    '.arrow { position: absolute; left: -2px; top: -1px; width: 22px; height: 26px; filter: drop-shadow(0 1px 1.5px rgba(56,50,41,.35)); }',
    '.face { position: absolute; left: 11px; top: 15px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid #fffaf1; background: #ad5135 center / cover no-repeat; box-shadow: 0 1px 3px rgba(56,50,41,.3); color: #fffaf1; font: 600 11px/24px Inter, system-ui, sans-serif; text-align: center; overflow: hidden; }',
    '.ring { position: fixed; left: 0; top: 0; width: 28px; height: 28px; margin: -14px 0 0 -14px; border-radius: 50%; border: 2px solid #ad5135; opacity: 0; pointer-events: none; }',
    '.ring.go { animation: ring 380ms ease-out; }',
    '@keyframes ring { from { opacity: .9; transform: scale(.4); } to { opacity: 0; transform: scale(1.4); } }',
    '@media (prefers-reduced-motion: reduce) { .ring.go { animation: none; } .hand { transition: none; } }'
  ].join('\\n');
  // A constructed sheet: a page whose policy forbids inline styles still lets it in.
  let css = null;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    root.adoptedStyleSheets = [sheet];
  } catch {
    css = document.createElement('style');
    css.textContent = rules;
  }
  const hand = document.createElement('div');
  hand.className = 'hand';
  // Built node by node: pages with Trusted Types (Google's) refuse innerHTML.
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'arrow');
  svg.setAttribute('viewBox', '0 0 22 26');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  const attrs = { d: 'M2 1.5 L2 20.5 L7 15.8 L10.6 23.6 L14 22.1 L10.5 14.5 L17.5 14.2 Z', fill: '#383229', stroke: '#fffaf1', 'stroke-width': '1.6', 'stroke-linejoin': 'round' };
  for (const k in attrs) path.setAttribute(k, attrs[k]);
  svg.appendChild(path);
  hand.appendChild(svg);
  const face = document.createElement('div');
  face.className = 'face';
  face.setAttribute('aria-hidden', 'true');
  hand.appendChild(face);
  const ring = document.createElement('div');
  ring.className = 'ring';
  if (css) root.append(css);
  root.append(ring, hand);
  (document.body || document.documentElement).appendChild(host);
  let quiet = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const api = {
    reduced,
    /** The helper is doing something now; its own input is its own. */
    acting: false,
    /** The person clicked or typed in this tab themselves: the helper waits until they write to it again. */
    tookOver: false,
    last: { x: -1000, y: -1000 },
    who(w) {
      face.textContent = '';
      face.style.backgroundImage = '';
      if (w && w.picture) face.style.backgroundImage = 'url("' + w.picture.replace(/"/g, '') + '")';
      else face.textContent = ((w && w.name) || '?').trim().charAt(0).toUpperCase();
      host.title = '';
    },
    move(x, y) {
      api.last = { x, y };
      // The page may have replaced the body since: put it back on top.
      if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
      hand.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
      hand.classList.add('on');
      clearTimeout(quiet);
      quiet = setTimeout(() => hand.classList.remove('on'), 2500);
    },
    press(x, y) {
      ring.style.left = x + 'px';
      ring.style.top = y + 'px';
      ring.classList.remove('go');
      void ring.offsetWidth;
      ring.classList.add('go');
    },
    hide() {
      hand.classList.remove('on');
    }
  };
  api.who(who);
  // A click or a key of the person's own: between the helper's actions, or a click away from its pointer while it acts.
  // Scrolling and moving the mouse to read along don't count.
  const theirs = (e) => {
    if (!e.isTrusted) return;
    if (!api.acting) { api.tookOver = true; return; }
    if (e.type === 'pointerdown' && Math.hypot(e.clientX - api.last.x, e.clientY - api.last.y) > 30) api.tookOver = true;
  };
  addEventListener('pointerdown', theirs, true);
  addEventListener('keydown', theirs, true);
  Object.defineProperty(window, KEY, { value: api, configurable: true });
  return { reduced };
}`;
