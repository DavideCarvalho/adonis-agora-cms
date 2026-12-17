---
"@adonis-agora/cms": patch
---

Docs: Adonis' bodyparser trims JSON strings by default, which eats the boundary spaces in rich text on save.

`json.trimWhitespaces` defaults to `true`, and the parser's reviver trims every string in the request body — including Tiptap text nodes, where a leading space at a mark boundary is content (`"Pensar"` + `" com mais clareza"` saved as `"Pensarcom mais clareza"`). The admin docs now spell out the one-line config (`trimWhitespaces: false` on the JSON parser) so saves round-trip intact.
