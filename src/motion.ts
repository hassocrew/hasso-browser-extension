// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

/**
 * The hand: how a helper's pointer moves, scrolls, presses and types in the person's own browser, so they can follow
 * it and pages react as they do to people (hover menus open, lists load as they scroll, fields check themselves).
 * Plans only, no browser here: the extension plays them (hand.ts). The model never sees any of
 * it: it says "click 12" and gets the page back.
 *
 * Not a way past a site's checks for robots: nothing here changes what the browser says it is, and a page that asks
 * whether you're a person is handed to the person.
 *
 * Every random choice comes from a seed per action, so a test replays the same path.
 */

export type Speed = 'quick' | 'calm';
export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface View {
  width: number;
  height: number;
}
/** One pointer position, `wait` ms after the one before. */
export interface Step extends Pt {
  wait: number;
}

/** Quick (the default) is calm's times halved. */
const pace = (speed: Speed) => (speed === 'quick' ? 0.5 : 1);
/** About one frame. */
export const FRAME = 16;

/** mulberry32: small, fast, and the same numbers for the same seed everywhere. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A seed from words (the action and its target), so the same action moves the same way. */
export function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Where to press: somewhere in the element's middle 60%, not its exact centre, and inside the window. */
export function aim(box: Box, view: View, r: () => number): Pt {
  const x = box.x + box.width * between(r, 0.2, 0.8);
  const y = box.y + box.height * between(r, 0.2, 0.8);
  return { x: clamp(Math.round(x), 1, view.width - 2), y: clamp(Math.round(y), 1, view.height - 2) };
}

/** How long a move takes, from how far and how big the target is (Fitts): 250 to 800 ms when calm. */
export function travelMs(distance: number, width: number, speed: Speed): number {
  const ms = 200 + 120 * Math.log2(distance / Math.max(width, 8) + 1);
  return clamp(ms, 250, 800) * pace(speed);
}

/** A gentle curve from one point to another: bent a little off the straight line, easing in and out. */
function curve(from: Pt, to: Pt, ms: number, view: View, r: () => number): Step[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  const bend = d * between(r, 0.04, 0.14) * (r() < 0.5 ? -1 : 1);
  // Perpendicular to the line, for the bend.
  const nx = d ? -dy / d : 0;
  const ny = d ? dx / d : 0;
  const c1 = { x: from.x + dx / 3 + nx * bend, y: from.y + dy / 3 + ny * bend };
  const c2 = { x: from.x + (2 * dx) / 3 + nx * bend * 0.6, y: from.y + (2 * dy) / 3 + ny * bend * 0.6 };
  const n = Math.max(2, Math.round(ms / FRAME));
  const steps: Step[] = [];
  for (let i = 1; i <= n; i++) {
    const t = ease(i / n);
    const u = 1 - t;
    const x = u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * to.x;
    const y = u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * to.y;
    steps.push({ x: clamp(Math.round(x), 0, view.width - 1), y: clamp(Math.round(y), 0, view.height - 1), wait: FRAME });
  }
  return steps;
}

/**
 * The pointer's way to a point. Long moves go a little past and come back, as a hand does; the last step is always
 * exactly the target.
 */
export function travel(from: Pt, to: Pt, width: number, view: View, speed: Speed, r: () => number): Step[] {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d < 2) return [{ ...to, wait: FRAME }];
  const ms = travelMs(d, width, speed);
  if (d < 400) return curve(from, to, ms, view, r);
  const past = Math.min(12, d * between(r, 0.02, 0.04));
  const over = { x: Math.round(to.x + ((to.x - from.x) / d) * past), y: Math.round(to.y + ((to.y - from.y) / d) * past) };
  const there = { x: clamp(over.x, 0, view.width - 1), y: clamp(over.y, 0, view.height - 1) };
  return [...curve(from, there, ms * 0.9, view, r), ...curve(there, to, 90 * pace(speed), view, r)];
}

/** A short rest on the target before pressing, and how long the button stays down. */
export function press(speed: Speed, r: () => number): { settle: number; hold: number } {
  return { settle: Math.round(between(r, 80, 200) * pace(speed)), hold: Math.round(between(r, 50, 110) * pace(speed)) };
}

/**
 * How far to scroll so a box sits in the middle of the window: 0 when it's already well in view (all of it, inside
 * the middle 80% of the height).
 */
export function scrollNeeded(box: Box, view: View): number {
  const top = view.height * 0.1;
  const bottom = view.height * 0.9;
  if (box.y >= top && box.y + box.height <= bottom) return 0;
  // Taller than the window: bring its top in.
  if (box.height > bottom - top) return Math.round(box.y - top);
  return Math.round(box.y + box.height / 2 - view.height / 2);
}

/**
 * Wheel steps for a distance (positive is down or right): smaller at the start and the end, about 100 px each in the
 * middle (twice that on long ways), never one jump.
 */
export function scrollSteps(distance: number, speed: Speed, r: () => number): { delta: number; wait: number }[] {
  const D = Math.round(distance);
  if (!D) return [];
  const size = (Math.abs(D) > 2000 ? 200 : 100) * between(r, 0.9, 1.1);
  const n = Math.max(2, Math.ceil(Math.abs(D) / size));
  const weights = Array.from({ length: n }, (_, i) => 0.35 + Math.sin((Math.PI * (i + 0.5)) / n));
  const sum = weights.reduce((a, b) => a + b, 0);
  const steps = weights.map((w) => ({ delta: Math.round((D * w) / sum), wait: Math.round(between(r, 18, 34) * pace(speed)) }));
  // Rounding: whatever is left goes on the last step, so the total is exact.
  steps[n - 1].delta += D - steps.reduce((a, s) => a + s.delta, 0);
  return steps;
}

/** Text longer than this types its first words key by key and puts the rest in at once, so a letter doesn't take minutes. */
export const ONE_BY_ONE = 160;

/**
 * How to type a text: `keys` one at a time with `waits` before each (30 to 70 ms when calm, longer after a space or
 * punctuation), then `rest` put in at once.
 */
export function typing(text: string, speed: Speed, r: () => number): { keys: string[]; waits: number[]; rest: string } {
  const chars = [...text];
  let cut = chars.length;
  if (chars.length > ONE_BY_ONE) {
    cut = 24;
    while (cut < chars.length && cut < 48 && chars[cut] !== ' ') cut++;
  }
  const keys = chars.slice(0, cut);
  const waits = keys.map((_, i) => {
    const after = i > 0 && /[\s.,;:!?]/.test(keys[i - 1]) ? between(r, 40, 90) : 0;
    return Math.round((between(r, 30, 70) + after) * pace(speed));
  });
  return { keys, waits, rest: chars.slice(cut).join('') };
}
