// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

/**
 * What runs inside a page, the same in the helper's own window in the app and in the person's browser (the
 * extension bundles this file): numbering what can be used, reading the words, and describing one element for the
 * rules. Plain, self-contained functions: each is sent to the page as its source.
 */

/** A page's words and numbered things, sized to a small model's window; the rest is a scroll or a click away. */
export const TEXT = 4000;
export const ITEMS = 40;

export interface Seen {
  items: string[];
  body: string;
  more: number;
}

/** Numbers what can be used (as data-hasso on the elements, so a number finds its element again) and reads the words. */
export const LOOK = `function (max) {
  const visible = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const all = [...document.querySelectorAll('a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [contenteditable="true"]')];
  const items = [];
  let n = 0;
  for (const el of all) {
    if (!visible(el) || el.type === 'hidden' || el.disabled) continue;
    n += 1;
    el.setAttribute('data-hasso', String(n));
    const tag = el.tagName.toLowerCase();
    const kind = tag === 'a' ? 'link' : tag === 'input' ? (el.type === 'submit' ? 'button' : 'field (' + (el.type || 'text') + ')') : tag === 'textarea' ? 'field' : tag === 'select' ? 'choice' : (el.getAttribute('role') || 'button');
    const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const value = (tag === 'input' || tag === 'textarea') && el.type !== 'password' ? (el.value || '') : '';
    const picked = tag === 'select' && el.selectedIndex >= 0 ? el.options[el.selectedIndex].label.trim() : '';
    const ticked = tag === 'input' && (el.type === 'checkbox' || el.type === 'radio') ? (el.checked ? ' (ticked)' : ' (not ticked)') : '';
    if (items.length < max) items.push('[' + n + '] ' + kind + ' "' + label + '"' + (value && kind.startsWith('field') && !ticked ? ' = "' + value.slice(0, 40) + '"' : '') + (picked ? ' = "' + picked.slice(0, 40) + '"' : '') + ticked);
  }
  const body = ((document.body && document.body.innerText) || '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return { items, body, more: n - items.length };
}`;

/** The page as the model reads it: title, address, words, then what it can use. */
export function seenText(title: string, url: string, seen: Seen): string {
  return `${title}\n${url}\n\n${seen.body.slice(0, TEXT)}${seen.body.length > TEXT ? '\n(…the page goes on)' : ''}\n\nWhat you can use:\n${seen.items.join('\n') || 'Nothing to click here.'}${seen.more > 0 ? `\n(and ${seen.more} more further down)` : ''}`;
}

/** What the rules need to know about an element: its words, and what it does, whatever its words say. */
export interface Described {
  label: string;
  named: string;
  search: boolean;
  submit: boolean;
  method: string;
  cardField: boolean;
  cardForm: boolean;
  password: boolean;
  /** Something to type in: a text field, a text area, a list, or editable text. */
  field: boolean;
  tag: string;
  host: string;
}

/** What an element is called and what it does, as the rules see it: by its effect, whatever its words. */
export const DESCRIBE = `function (h) {
  const label = (h.getAttribute('aria-label') || h.innerText || h.value || h.getAttribute('title') || h.getAttribute('name') || '').replace(/\\s+/g, ' ').trim();
  const named = [h.getAttribute('autocomplete'), h.getAttribute('name'), h.id, h.getAttribute('placeholder'), h.getAttribute('aria-label'),
    ...(h.id ? [...document.querySelectorAll('label[for="' + CSS.escape(h.id) + '"]')].map((l) => l.innerText) : []),
    h.closest('label') && h.closest('label').innerText].filter(Boolean).join(' ');
  const form = h.closest('form') || h.form || null;
  const search = h.type === 'search' || /^(q|query|search|s|keywords?)$/i.test(h.name || '') || !!h.closest('[role="search"]') || !!(form && (form.getAttribute('role') || '').includes('search'));
  const tag = h.tagName.toLowerCase();
  // A form's submitter: a submit input, an image input, or a button that isn't type=button or reset (the default is submit).
  const submit = (tag === 'input' && /^(submit|image)$/i.test(h.type)) || (tag === 'button' && !/^(button|reset)$/i.test(h.getAttribute('type') || 'submit') && !!form);
  // A form that sends somewhere: any method but GET.
  const method = (h.getAttribute('formmethod') || (form && form.getAttribute('method')) || 'get').toLowerCase();
  // Card fields by their autocomplete names, in a form that has any.
  const cardForm = !!(form && form.querySelector('[autocomplete^="cc-"]'));
  const autocomplete = (h.getAttribute('autocomplete') || '').toLowerCase();
  const field = (tag === 'input' && !/^(button|submit|image|reset|checkbox|radio|file|hidden|range|color)$/i.test(h.type)) || tag === 'textarea' || tag === 'select' || !!h.isContentEditable;
  return { label, named, search, submit, method, cardField: autocomplete.startsWith('cc-'), cardForm, password: tag === 'input' && h.type === 'password', field, tag, host: location.hostname };
}`;
