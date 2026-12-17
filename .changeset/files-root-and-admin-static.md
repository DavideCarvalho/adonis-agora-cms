---
"@adonis-agora/cms": minor
"@adonis-agora/cms-admin": patch
---

Files storage: `files.root` now accepts an absolute path, so a built app (`build/` is recreated on each deploy) can keep its Markdown in a persistent directory or mounted volume instead of losing production edits on the next build; the provider and CLI resolve absolute roots as-is. Admin provider: hashed assets under `/assets/` are served with immutable cache headers, missing asset paths now 404 instead of falling back to `index.html`, common image/font/wasm content types are recognized, and the panel's same-origin redirect check rejects backslash and control-character variants (`/\host`) that browsers normalize into off-origin redirects.
