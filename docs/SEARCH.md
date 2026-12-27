# PDF Search & Search Index Clearing

## Logical Search Index Clearing (`engine.clearSearchIndex()`) — #1310

Long-lived viewer sessions can release retained search-index text for the currently open PDF without closing the document:

```ts
await engine.clearSearchIndex();
```

### What it clears

- Sends an asynchronous `{ type: "clearSearchIndex" }` request to the active document's dedicated PDF Web Worker.
- Calls `SearchIndex::clear()` in Rust WASM (`pages.clear()` and `bigrams.clear()` via `vellum_rs_index_clear`) and clears the worker's `indexedPages` tracking set **for that document instance only**.
- Is idempotent (safe to call repeatedly).
- Does **not** affect any other open viewer/worker instance.

### What it preserves

- Keeps the document open.
- Preserves viewer position (`currentPage`), scroll offset, `zoom`, and `rotation`.
- Preserves unsaved edits (`engine.isDocumentDirty()`), annotations, undo/redo history, and `contentRevision`.
- On the next `engine.search(...)`, the worker lazily re-indexes pages from the current PDFium document state (including any page edits made before the re-search) and returns up-to-date matches.

### Scope Limits & Non-Guarantees (Important)

`clearSearchIndex()` performs **logical index clearing only**. It does **not** guarantee:

- **Physical memory zeroization** (`memset`/secure wipe) of WASM linear memory, allocator freelists, JavaScript strings/heaps, garbage-collector-retained buffers, browser process memory, OS swap, or crash dumps.
- **Whole-document deletion or redaction** — the underlying PDF document bytes in PDFium (`FPDF_DOCUMENT`), loaded text-page caches, rendered canvases/tiles, and saved files remain intact.
- **Clearing annotations, form field values, or undo/redo journals** — use the corresponding document/annotation APIs or dispose the viewer when those must be discarded.

If your threat model requires releasing the document bytes and worker heap, call `engine.clear()` / `engine.dispose()` or close/reload the browser tab/process.

---

## Hyphenated Line Breaks & Cross-Line Phrase Search — #1427

PDFium emits different markers across line breaks depending on the PDF producer:

- **End-of-line hyphenation**: `con-` / `tract` (emitted by PDFium as `U+0002` in `FPDFText_GetUnicode` or `U+FFFE` in `FPDFText_GetText`), Unicode soft hyphen (`U+00AD`), or literal `-\r\n` / `-\n` / `-\r`. Searching `contract` (literal, `wholeWord`, or regex) collapses these markers between non-whitespace characters and returns highlight rectangles spanning both lines.
- **Inline hyphens preserved**: `well-known` does not match `wellknown`, and trailing hyphens followed by whitespace (`foo-\n bar`) are not collapsed.
- **Cross-line whole-word phrase search**: When `wholeWord: true`, line-break runs (`[ \t]*[\r\n]+[ \t]*`) are mapped to a single space so searching `hello world` matches `hello\r\nworld` (and `hello\nworld`, `hello \r\nworld`, `hello\r\n world`) while still enforcing Unicode word boundaries (`xhello\r\nworld` and `hello\r\nworldx` do not match).
- **Text extraction normalization**: `extractPageText()` maps PDFium's internal STX soft-hyphen code (`U+0002`) to Unicode soft hyphen (`U+00AD`), preserving 1:1 UTF-16 character offsets without leaking ASCII control characters.
