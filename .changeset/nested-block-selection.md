---
"@adonis-agora/cms-react": minor
---

The visual editor selects blocks nested inside blocks.

`fields.blocks` could already sit inside another block's fields, and the document walker
(`getByPath`) already understood `layout[0].itens[1].numeros[0].valor` — but selection did not.
`selectFromPath` took the **first** index in the path, so a canvas click anywhere inside the hero
opened the hero itself, and the inspector then listed the hero's fields instead of the piece that
was clicked. Building a page out of blocks you can click into was impossible.

Selection now walks the path from the deepest index outwards and takes the first candidate that
resolves to a blocks field (`templates/blocks-path.ts`, `blocksAtPath`). For
`layout[0].itens[3].numeros[0].valor` that is `layout[0].itens` row 3 — the `numeros` block —
because `...itens[3]` is the block that owns the array. The outline keeps listing the page's top
level, a nested selection keeps its section lit, and "Add a block" writes into the block you are
editing (the page layout when nothing is selected).

The resolver lives in `templates/blocks-path.ts` and is covered by `test/blocks-path.spec.ts`.
