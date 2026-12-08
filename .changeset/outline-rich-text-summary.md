---
"@adonis-agora/cms-react": patch
---

The outline says what a rich text block, or a block that holds blocks, contains.

`rowSummary` only read string values, so a block whose first field was `richText` showed an empty
line in "On this page" — the document is `{ tiptap: … }`, an object. It also stopped at `blocks`
fields. It now walks the editor document for its text, and when the row holds blocks it asks the
first child that has text, so a section built out of sub-blocks gets a real title in the outline.
