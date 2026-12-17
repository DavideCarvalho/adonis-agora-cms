---
"@adonis-agora/cms-admin": patch
"@adonis-agora/cms-react": patch
---

A panel embedded in a sandboxed document no longer fails its list over `document.cookie`.

`csrfHeaders()` ran on every API request and read `document.cookie` unguarded: inside a sandboxed document without `allow-same-origin` that throws a `SecurityError`, so every query failed and the list page answered "failed to load" — over a header reads never needed. An unreadable jar now sends no header.

The same best-effort treatment covers the other two unguarded writes: the sidebar-state cookie and the two `localStorage.setItem` calls (saved list filters, chosen list columns), joining every other storage access in the panel, which already fell back quietly.
