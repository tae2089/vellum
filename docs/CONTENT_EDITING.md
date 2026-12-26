# Editing text in a PDF (#1614)

## What the preview shows

**Seven lines in the preview can become one line in the PDF.** The
`<vellum-content-edit-overlay>` uses `reflowParagraphLines()` to estimate line
breaks at the preview width. `PdfWorkerClient.replaceTextObject()` replaces one
text object on a single line at its existing position. Long text can overlap
nearby content or be clipped at the page edge. Check the rendered page and
shorten the text if needed before saving.

For multiple lines, the host must measure the text with the chosen font and
position a separate text object for each line. Passing newline characters
causes the single-object replacement to fail. Repeating the call on the same
object overwrites the previous line.

## Connecting the overlay to the PDF

1. Use `await client.getTextObjects(pageIndex)` to populate the overlay.
   Identify each object by both `pageIndex` and `objectIndex`. Object indices
   are local to each page.
2. The overlay updates its local objects and history before emitting
   `vellum-content-edit-text`. For `event.detail.kind === "replace-text"`,
   call `await client.replaceTextObject(pageIndex, objectIndex, text)` using
   `event.detail.after` for `text`. Use `before` for `vellum-content-edit-undo`
   and `after` for `vellum-content-edit-redo`. Process one edit at a time on
   the same open document.
3. If neither the original nor the fallback font can represent the entire
   input, the worker preserves the original object and returns `replaced: false`.
   On a false result or a rejected request, report the failure and restore the
   overlay and its history to the last confirmed version.
4. On success, `usedFallbackFont` indicates a font change that can affect
   spacing. If `newObjectIndex` differs from `objectIndex`, call
   `overlay.applyObjectReindex(pageIndex, objectIndex, newObjectIndex)`
   to update the selection, cached objects and history. Update any host-owned
   references too. Refresh the page and persist the bytes returned by
   `await client.saveDocument()` when the user saves.
