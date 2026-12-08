---
"@adonis-agora/cms-react": patch
---

The outline says what a rich text block contains.

`rowSummary` only read string values, so a block whose first field was `richText` showed an empty
line in "On this page" — the document is `{ tiptap: … }`, an object. The summary now walks the
editor document and uses its text.
