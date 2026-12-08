---
"@adonis-agora/cms-react": minor
---

Dragging a block in the preview swaps it in place, while you drag.

On a page that renders itself (React, Vue — anything the bridge detects as owning its DOM) the
canvas never moved a block until you released: the whole reorder happened on `pointerup`, so the
drag felt blind. The bridge now counts how many siblings ended above the pointer on every move and
asks the admin for that index, so the page repaints with the new order as the pointer crosses each
block. Static pages keep the old behaviour — the iframe reshuffles the node itself on drop.

The outline rows and the array/block cards in the inspector also keep their sortable transition
after a drop (`useSortable({ transition })`), so they slide instead of snapping.
