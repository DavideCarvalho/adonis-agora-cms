---
"@adonis-agora/cms-react": patch
---

The visual editor no longer crashes with "Invalid base URL" in a sandboxed panel.

`LivePreview` built its `postMessage` target with `new URL(url, window.location.origin)`. A document embedded without `allow-same-origin` reports an opaque origin (`location.origin === 'null'`), so the constructor threw and the page under edit failed to render at all. `previewOriginFor` resolves against the real `href` instead, then the URL alone, and posts to `'*'` when the target is opaque (which matches no specific origin).
