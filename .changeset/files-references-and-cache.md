---
"@adonis-agora/cms": minor
"@adonis-agora/cms-react": minor
---

The files store guards references, caches reads, and the palette is always fresh — and searchable.

Deleting or renaming a referenced document in the `files` store used to remove/rename the file and silently break every `relation`/`upload` pointing at it (a renamed slug is a new id here, since the file name is the id). Both now refuse with a `CmsConflictError` naming the referrers and their field paths — including references nested in blocks, arrays and groups — and `{ force: true }` remains the explicit override. Self-references never block.

File reads are cached by path + mtime + size (raw text and decoded documents, cloned on the way out), so repeated finds no longer re-read and re-parse the whole collection; writes invalidate their entry and outside edits are picked up when mtime/size changes.

In the panel, the block palette refetches on every editor mount (`staleTime: 0`) so a component created elsewhere appears immediately, and gains a filter input once there are enough entries to need one.
