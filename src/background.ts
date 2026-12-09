// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

/**
 * The hassō extension: lets a helper use the person's own Chrome or Edge when they ask. It reaches the app through native messaging (only our host, only this
 * extension), works only in the tabs a helper opened (in a tab group with its name), and acts through the debugger
 * so clicks and typing are the browser's own input, played by the hand (hand.ts).
 *
 * What it does is a fixed list of operations; no code comes from the app. The rules (sending asks, paying and
 * passwords are theirs) are the app's, in its browser skill; this side stops anything a click would send when asked
 * to guard it, and reports it.
 */
import { DESCRIBE, ITEMS, LOOK, type Described, type Seen } from './page.ts';
import type { Speed } from './motion.ts';
import { Hand, KEY_NAMES, STOPPED, TakenOver, type Cdp } from './hand.ts';

// The extension APIs, typed as far as we use them.
declare const chrome: any;

const HOST = 'studio.hasso.browser';
const VERSION = 1;
/** The debugger lets go this long after the last action, so Chrome's bar comes and goes with the work. */
const LET_GO_MS = 20_000;

type Args = Record<string, any> & { helper?: { id: string; name: string; picture?: string }; tab?: number; speed?: Speed };
interface Helper {
  name: string;
  picture?: string;
  tabs: number[];
  group?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let port: any = null;
/** Each helper's tabs and group, kept for the session (a restart of the service worker doesn't lose them). */
let helpers: Record<string, Helper> = {};
const attached = new Set<number>();
const letGo = new Map<number, ReturnType<typeof setTimeout>>();
const hands = new Map<number, Hand>();
/** Tabs the person took over: the helper waits there until they write to it again (resume). */
const paused = new Set<number>();
/** Tabs given back by resume: the next action clears the page's own mark too. */
const fresh = new Set<number>();
/** Sends stopped while a guarded action ran, per tab. */
const guarding = new Map<number, { sent: string | null }>();

async function load() {
  helpers = ((await chrome.storage.session.get('helpers')).helpers as Record<string, Helper>) ?? {};
}
const save = () => chrome.storage.session.set({ helpers });

function browserName(): string {
  const brands = (navigator as any).userAgentData?.brands as { brand: string }[] | undefined;
  const named = brands?.map((b) => b.brand).find((b) => /Edge|Chrome|Chromium|Opera|Brave/i.test(b));
  return named ?? 'Chrome';
}

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    port = null;
    return;
  }
  port.onMessage.addListener((msg: any) => void onMessage(msg));
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
  });
  port.postMessage({ type: 'hello', version: VERSION, extension: chrome.runtime.getManifest().version, browser: browserName() });
}

async function onMessage(msg: any) {
  if (msg?.type === 'down' || msg?.type === 'too-old') return;
  if (typeof msg?.id !== 'string' || typeof msg?.op !== 'string') return;
  try {
    const result = await run(msg.op, (msg.args ?? {}) as Args);
    port?.postMessage({ id: msg.id, ok: true, result });
  } catch (e) {
    port?.postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

// ---- The debugger, one tab at a time ----

const cdpOf = (tabId: number): Cdp => (method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

async function attach(tabId: number) {
  clearTimeout(letGo.get(tabId));
  letGo.set(tabId, setTimeout(() => void detach(tabId), LET_GO_MS));
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (e) {
    if (!/already attached/i.test(String(e))) throw new Error('This tab can’t be used: it may be one of the browser’s own pages, or another tool is controlling it.');
  }
  attached.add(tabId);
}
async function detach(tabId: number) {
  clearTimeout(letGo.get(tabId));
  letGo.delete(tabId);
  if (!attached.delete(tabId)) return;
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

chrome.debugger.onDetach.addListener((source: { tabId?: number }, reason: string) => {
  if (source.tabId === undefined) return;
  attached.delete(source.tabId);
  hands.delete(source.tabId);
  // Cancel in Chrome's bar is the person saying stop: that helper's reply stops.
  if (reason === 'canceled_by_user') port?.postMessage({ type: 'event', what: 'stopped', tab: source.tabId, helper: ownerOf(source.tabId) });
});

/** While an action is guarded, anything it would send (a form posted, a script's POST) is stopped before it leaves. */
chrome.debugger.onEvent.addListener((source: { tabId?: number }, method: string, params: any) => {
  if (method !== 'Fetch.requestPaused' || source.tabId === undefined) return;
  const tabId = source.tabId;
  const g = guarding.get(tabId);
  const req = params.request as { method: string; url: string };
  const sends = !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && ['Document', 'XHR', 'Fetch'].includes(params.resourceType);
  if (g && sends) {
    let host = 'the website';
    try {
      host = new URL(req.url).hostname;
    } catch {
      /* keep the plain words */
    }
    g.sent = `${req.method} ${host}`;
    // Aborted, not blocked: a blocked page load would leave Chrome's error page in their tab; aborted, the page stays.
    void chrome.debugger.sendCommand({ tabId }, 'Fetch.failRequest', { requestId: params.requestId, errorReason: 'Aborted' }).catch(() => {});
    return;
  }
  void chrome.debugger.sendCommand({ tabId }, 'Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
});

async function guarded(tabId: number, act: () => Promise<void>): Promise<string | null> {
  const cdp = cdpOf(tabId);
  const g = { sent: null as string | null };
  guarding.set(tabId, g);
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  try {
    await act();
    await settle(tabId);
  } finally {
    guarding.delete(tabId);
    await cdp('Fetch.disable').catch(() => {});
  }
  return g.sent;
}

/** Waits for what an action set off: a page loading, then a moment of quiet. */
async function settle(tabId: number) {
  await sleep(300);
  for (let i = 0; i < 80; i++) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.status === 'complete') break;
    await sleep(100);
  }
  await sleep(200);
}

// ---- Tabs: only the ones a helper opened ----

function helperOf(args: Args): Helper {
  const h = args.helper;
  if (!h?.id) throw new Error('Which helper is asking?');
  const known = (helpers[h.id] ??= { name: h.name, tabs: [] });
  known.name = h.name || known.name;
  if (h.picture) known.picture = h.picture;
  return known;
}

async function tabOf(args: Args): Promise<number> {
  const helper = helperOf(args);
  const tabId = typeof args.tab === 'number' ? args.tab : helper.tabs.at(-1);
  if (tabId === undefined || !helper.tabs.includes(tabId)) throw new Error('That isn’t one of the tabs the helper opened. Open the page with action "open" first.');
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    helper.tabs = helper.tabs.filter((t) => t !== tabId);
    void save();
    throw new Error('That tab has been closed. Open the page again with action "open".');
  }
  return tabId;
}

/** Which helper opened a tab. */
const ownerOf = (tabId: number) => Object.entries(helpers).find(([, h]) => h.tabs.includes(tabId))?.[0];

/** The hand in a tab, for one action: begun here, ended by run when the action is over. */
async function handOf(tabId: number, args: Args, used: { tab: number; hand: Hand }[]): Promise<Hand> {
  if (paused.has(tabId) && !fresh.has(tabId)) throw new TakenOver();
  await attach(tabId);
  let hand = hands.get(tabId);
  if (!hand) {
    hand = new Hand(cdpOf(tabId));
    hands.set(tabId, hand);
  }
  hand.speed = args.speed === 'calm' ? 'calm' : 'quick';
  const helper = helperOf(args);
  await hand.ensure({ name: helper.name, picture: helper.picture }).catch(() => {});
  used.push({ tab: tabId, hand });
  await hand.begin(fresh.delete(tabId));
  paused.delete(tabId);
  return hand;
}

async function inGroup(helper: Helper, tabId: number) {
  try {
    if (helper.group !== undefined && (await chrome.tabGroups.get(helper.group).catch(() => null))) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: helper.group });
      return;
    }
    helper.group = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(helper.group, { title: helper.name, color: 'orange' });
  } catch {
    /* no tab groups here (a window type without them): the tab still works */
  }
}

/** What's on the page, as the app's browser skill reads it everywhere (page.ts). */
async function look(tabId: number): Promise<{ tab: number; title: string; url: string; seen: Seen }> {
  await attach(tabId);
  const cdp = cdpOf(tabId);
  let seen: Seen | undefined;
  // A page still loading may swap its document under us: try again a moment later.
  for (let i = 0; i < 3 && !seen; i++) {
    const r = await cdp<any>('Runtime.evaluate', { expression: `(${LOOK})(${ITEMS})`, returnByValue: true }).catch(() => null);
    seen = r?.result?.value as Seen | undefined;
    if (!seen) await sleep(400);
  }
  const t = await chrome.tabs.get(tabId);
  return { tab: tabId, title: t.title ?? '', url: t.url ?? '', seen: seen ?? { items: [], body: '', more: 0 } };
}

async function describe(tabId: number, n: number): Promise<Described | null> {
  await attach(tabId);
  const r = await cdpOf(tabId)<any>('Runtime.evaluate', { expression: `(() => { const el = document.querySelector('[data-hasso="${Math.floor(n)}"]'); return el ? (${DESCRIBE})(el) : null; })()`, returnByValue: true });
  return (r?.result?.value as Described | null) ?? null;
}

const gone = (n: number) => new Error(`There’s no [${n}] on this page any more. Look at the page again with action "open" and no url.`);
const coveredError = (n: number, what: string) => new Error(`Something is covering [${n}]: “${what}”. Close it first (its own button), or pick something else.`);

// ---- What the app can ask for ----

async function run(op: string, args: Args): Promise<unknown> {
  const used: { tab: number; hand: Hand }[] = [];
  try {
    return await act(op, args, used);
  } catch (e) {
    // The person took over: that tab waits for them.
    if (e instanceof TakenOver) for (const u of used) paused.add(u.tab);
    // Stop lets go of the tab mid-action: whatever the debugger said, it was Stop.
    if (used.some((u) => u.hand.wasStopped)) throw new Error(STOPPED);
    throw e;
  } finally {
    for (const u of used) u.hand.end();
  }
}

async function act(op: string, args: Args, used: { tab: number; hand: Hand }[]): Promise<unknown> {
  switch (op) {
    case 'open': {
      const helper = helperOf(args);
      if (!args.url) return look(await tabOf(args));
      const url = /^https?:\/\//i.test(args.url) ? args.url : `https://${args.url}`;
      // A new tab of its own, in front, in its group.
      const tab = await chrome.tabs.create({ url, active: true });
      helper.tabs.push(tab.id);
      await inGroup(helper, tab.id);
      void save();
      await settle(tab.id);
      return look(tab.id);
    }
    case 'look':
      return look(await tabOf(args));
    case 'describe':
      return describe(await tabOf(args), Number(args.n));
    case 'click': {
      const tabId = await tabOf(args);
      const hand = await handOf(tabId, args, used);
      const n = Number(args.n);
      let res: { covered?: string; gone?: boolean } = {};
      const act = async () => {
        res = await hand.click(n, args.double ? 2 : 1);
      };
      const sent = args.guard ? await guarded(tabId, act) : (await act(), await settle(tabId), null);
      if (res.gone) throw gone(n);
      if (res.covered) throw coveredError(n, res.covered);
      return { sent, ...(await look(tabId)) };
    }
    case 'fill': {
      const tabId = await tabOf(args);
      const hand = await handOf(tabId, args, used);
      const n = Number(args.n);
      const res = await hand.click(n);
      if (res.gone) throw gone(n);
      if (res.covered) throw coveredError(n, res.covered);
      // What's there already is selected and typed over, as a person would.
      const had = await cdpOf(tabId)<any>('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector('[data-hasso="${Math.floor(n)}"]'); if (!el) return false; el.focus(); if (typeof el.select === 'function') { el.select(); return !!el.value; } if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return !!el.textContent; } return false; })()`,
        returnByValue: true
      });
      if (had?.result?.value) await hand.key('Backspace');
      await hand.type(String(args.text ?? ''), `fill ${n}`);
      let sent: string | null = null;
      if (args.enter) sent = await guarded(tabId, () => hand.key('Enter'));
      else await sleep(150);
      return { sent, ...(await look(tabId)) };
    }
    case 'choose': {
      const tabId = await tabOf(args);
      const hand = await handOf(tabId, args, used);
      const n = Number(args.n);
      const d = await describe(tabId, n);
      if (!d) throw gone(n);
      if (d.tag === 'select') {
        // Chrome draws a list's popup outside the page: the pointer goes to it, and the choice is made in the page.
        if (!(await hand.hover(n))) throw gone(n);
        const r = await cdpOf(tabId)<any>('Runtime.evaluate', {
          expression: `((want) => { const el = document.querySelector('[data-hasso="${Math.floor(n)}"]'); if (!el) return null; const w = want.trim().toLowerCase(); const o = [...el.options].find((o) => o.label.trim().toLowerCase() === w) || [...el.options].find((o) => o.value.toLowerCase() === w) || [...el.options].find((o) => o.label.toLowerCase().includes(w)); if (!o) return [...el.options].map((o) => o.label.trim()).slice(0, 30); el.focus(); el.value = o.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })(${JSON.stringify(String(args.text ?? ''))})`,
          returnByValue: true
        });
        const v = r?.result?.value;
        if (Array.isArray(v)) throw new Error(`[${n}] has no choice “${args.text}”. Its choices: ${v.join('; ')}.`);
        if (v !== true) throw gone(n);
      } else {
        const res = await hand.click(n);
        if (res.gone) throw gone(n);
        if (res.covered) throw coveredError(n, res.covered);
      }
      await settle(tabId);
      return look(tabId);
    }
    case 'scroll': {
      const tabId = await tabOf(args);
      const hand = await handOf(tabId, args, used);
      const dir = String(args.direction ?? 'down');
      if (typeof args.n === 'number' && !['left', 'right'].includes(dir)) {
        if (!(await hand.bringIntoView(args.n))) throw gone(args.n);
      } else {
        const v = await cdpOf(tabId)<any>('Runtime.evaluate', { expression: '({ width: innerWidth, height: innerHeight })', returnByValue: true });
        const view = v.result.value as { width: number; height: number };
        let inside = null;
        if (typeof args.n === 'number') {
          const w = await hand.where(args.n);
          if (!w) throw gone(args.n);
          inside = w.box;
        }
        const across = dir === 'left' || dir === 'right';
        const amount = Math.round((across ? (inside?.width ?? view.width) : view.height) * 0.8) * (dir === 'up' || dir === 'left' ? -1 : 1);
        await hand.wheel(across ? amount : 0, across ? 0 : amount, view, inside, `scroll ${dir} ${args.n ?? ''}`);
      }
      await settle(tabId);
      return look(tabId);
    }
    case 'key': {
      const tabId = await tabOf(args);
      const hand = await handOf(tabId, args, used);
      const name = String(args.key ?? '');
      if (!KEY_NAMES.includes(name)) throw new Error(`No key "${name}". Use one of: ${KEY_NAMES.join(', ')}.`);
      const sent = await guarded(tabId, () => hand.key(name));
      return { sent, ...(await look(tabId)) };
    }
    case 'back': {
      const tabId = await tabOf(args);
      await attach(tabId);
      const h = await cdpOf(tabId)<any>('Page.getNavigationHistory');
      const prev = h.entries[h.currentIndex - 1];
      if (!prev) throw new Error('There’s no page before this one in the tab.');
      await cdpOf(tabId)('Page.navigateToHistoryEntry', { entryId: prev.id });
      await settle(tabId);
      return look(tabId);
    }
    case 'tabs': {
      const helper = helperOf(args);
      if (typeof args.switch === 'number') {
        await tabOf({ ...args, tab: args.switch });
        await chrome.tabs.update(args.switch, { active: true });
        return look(args.switch);
      }
      if (typeof args.close === 'number') {
        const tabId = await tabOf({ ...args, tab: args.close });
        await detach(tabId);
        await chrome.tabs.remove(tabId);
        helper.tabs = helper.tabs.filter((t) => t !== tabId);
        void save();
      }
      const open = [];
      for (const id of helper.tabs) {
        const t = await chrome.tabs.get(id).catch(() => null);
        if (t) open.push({ tab: id, title: t.title ?? '', url: t.url ?? '', active: !!t.active });
      }
      helper.tabs = open.map((t) => t.tab);
      void save();
      return open;
    }
    case 'stop': {
      // Stop in the chat: the hand ends where it is and lets go of the helper's tabs.
      const helper = helpers[args.helper?.id ?? ''];
      for (const id of helper?.tabs ?? []) {
        hands.get(id)?.stop();
        await detach(id);
      }
      return true;
    }
    case 'resume': {
      const helper = helpers[args.helper?.id ?? ''];
      for (const id of helper?.tabs ?? []) {
        if (paused.has(id)) fresh.add(id);
      }
      return true;
    }
    case 'release': {
      const helper = helperOf(args);
      for (const id of helper.tabs) await detach(id);
      return true;
    }
    default:
      throw new Error(`The extension can’t do "${op}".`);
  }
}

// A closed tab is let go of.
chrome.tabs.onRemoved.addListener((tabId: number) => {
  attached.delete(tabId);
  paused.delete(tabId);
  fresh.delete(tabId);
  hands.delete(tabId);
  clearTimeout(letGo.get(tabId));
  letGo.delete(tabId);
});

// Reach the app now, when the browser starts, and every half minute while it isn't there.
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.create('link', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a: { name: string }) => {
  if (a.name === 'link') connect();
});
void load().then(connect);
