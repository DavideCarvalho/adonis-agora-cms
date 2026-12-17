---
"@adonis-agora/cms-react": patch
---

Reorder blocks and array rows with the keyboard, and keep a reference block in the palette when its list fails to load.

The outline and the structured row builders only had a pointer sensor, so reordering was unreachable without a mouse (the row builders had arrow buttons; the outline had neither). Both now register dnd-kit's `KeyboardSensor` with `sortableKeyboardCoordinates`: focus a drag handle, press Space to lift, arrows to move, Space to drop.

Separately, `usePalette` treated a failed document list like a loading one (`data` is undefined either way), so a reference block simply disappeared from the palette with no way to add it. An error now reads as an empty list, which keeps the block's own entry with the picker inside the row.

`documentLabel` also falls back to a `nome` field, between `name` and `label`.
