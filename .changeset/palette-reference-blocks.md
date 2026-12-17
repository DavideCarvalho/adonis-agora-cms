---
"@adonis-agora/cms-react": minor
---

The palette lists a reference block's documents by name.

A block whose only field is a relation — a saved component, for instance — becomes one palette entry
per document, labelled with the document's title. Adding "Cartão de destaque" writes
`{ type: 'componente', referencia: '<id>' }` straight away, instead of inserting an empty block and
then asking for the document inside it. The in-page "+" menu and a palette drag carry the same
pre-filled values.

A collection with nothing saved yet keeps the block's own entry, so the picker inside the row is
still reachable; while the list loads the palette waits rather than showing a name that is about to
change. The outline summary also uses the referenced document's name instead of its id.
