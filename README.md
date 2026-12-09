# hassō extension for Chrome and Edge

This is the source of the browser extension for [hassō](https://hasso.studio), a free AI helper for your computer. With it, when you ask your helper to do something in your own browser ("look this up in my Chrome", "fill in this form for me"), it can open a tab and work there while you watch.

It does nothing on its own. It only works with the hassō app installed on the same computer.

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/kjpifhnifbphafikkmnjhekjcmjchnol) or [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ogceohdlfmkfjkdhfefdkoincnpmjdii), then connect it from the hassō app.

## What it does, and what it doesn't

- It works only in tabs the helper opened itself, grouped under the helper's name. It never reads or touches your other tabs.
- Clicks and typing are real browser input, played at a human pace with a pointer that shows the helper's picture, so you can follow along.
- If you click or type in the helper's tab yourself, it stops and waits until you write to it again. Stop in the app, or Cancel in Chrome's bar, stops it at once.
- When the app asks it to guard an action, anything that action would send (a form, a payment, a message) is stopped before it leaves, and the app asks you first.
- The app's rules decide the rest: it asks before using a site, and passwords, payment details and sending stay yours.
- It runs a fixed list of operations (open, look, click, fill, choose, scroll, key, back, tabs). No code comes from the app or from a model.
- It doesn't try to get past a site's checks for robots, and it doesn't change what the browser says it is.

## Permissions

| Permission | Why |
|---|---|
| `debugger` | To click, type and scroll as real input in the helper's own tabs, and to read those pages. Chrome shows a bar while it's in use. |
| `nativeMessaging` | To talk to the hassō app on this computer, and nothing else. |
| `tabs`, `tabGroups` | To open the helper's tabs and keep them in a group with its name. |
| `storage` | To remember which tabs belong to which helper while the browser is open. |
| `alarms` | To reconnect to the app if it restarts. |

## How it talks to the app

The hassō app registers a native messaging host, `studio.hasso.browser`, that accepts only this extension's ids. The extension connects to it and answers requests of the form `{ id, op, args }` with `{ id, ok, result }` or `{ id, ok: false, error }`. Everything else, such as which helper may use which site, lives in the app.

## Build it yourself

You need Node 22 or newer.

```bash
npm install
npm run build
```

Then open `chrome://extensions` (or `edge://extensions`), turn on Developer mode, and load the `dist` folder. A build made this way keeps the development key in `manifest.json`, so it has the same id the app already accepts for development builds. `npm run build:store` leaves the key out and packs the zip the stores take.

## Files

- `src/background.ts`: the service worker: the link to the app, the helper's tabs, the operations.
- `src/hand.ts`: plays clicks, scrolling and typing through the debugger.
- `src/motion.ts`: how the pointer moves, scrolls and types. Plans only, seeded, so a path can be replayed.
- `src/page.ts`: what runs inside the page: numbering what can be used, reading the words, describing one element.
- `src/pointer.ts`: the pointer drawn on the page.
- `_locales/`: the extension's description in ten languages.

## Problems and questions

Open an issue here, or write to hi@hasso.studio. Please report anything that looks like a security problem by email rather than in a public issue.

## Licence

MIT, see [LICENSE](LICENSE). Copyright 2026 Hasso Studio Ltd. The name hassō and its logo are not covered by the licence.
