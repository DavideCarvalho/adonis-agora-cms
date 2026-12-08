---
"@adonis-agora/cms-react": minor
---

The preview keeps the block toolbar on the block you clicked.

The drag / edit / delete bar lived under the pointer: `mousemove` moved it to whatever block was
hovered and leaving the document hid it. Reaching a button meant travelling off the block, at
which point the bar vanished — the only way to hit one was to aim at a control that disappeared
while you moved towards it.

Clicking a block now pins the bar to it. Hover no longer relocates a pinned bar, leaving the frame
does not hide it, and scrolling keeps it on the block. Clicking outside every block, pressing
Escape inside the preview, deleting the block, or losing it to a re-render releases the pin. The
selected block keeps its outline while pinned and loses it on release.

`docs/admin.mdx` documents the interaction next to nested blocks.
