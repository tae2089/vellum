# PDF Content Edit (Direct Text & Image Editing) — Feasibility & Architecture Note

This note documents the engineering trade-offs for adding Apryse/Acrobat-style **direct PDF Content Edit** (in-place paragraph reflow, font glyph editing, and inline image replacement) to Vellum.

## 1. Why Direct PDF Content Edit Is Hard

PDF is a **final-form page description language**, not a flowable document format:

1. **Subsetted Fonts & CID/ToUnicode Mappings**: Most Korean/CJK PDFs embed subsetted TrueType/OpenType fonts containing only the glyphs originally present on the page. Inserting a character that was not in the original subset (e.g., typing a new Hangul syllable) requires loading an external fallback font (`fonts.json` / `NotoSansKR`), generating a new `/Font` object + `/ToUnicode` CMap, and splitting the text run.
2. **Paragraph Reconstruction & Line Reflow**: PDF content streams store positioned glyph runs (`BT ... Tm ... Tj/TJ ... ET`) without semantic paragraphs, word-wrap margins, or table cell boundaries. Reflowing a multi-line paragraph risks colliding with neighboring columns, lines, or vector graphics.
3. **Form XObjects & Clipping Paths**: Text and images may live inside nested Form XObjects (`/Subtype /Form`) with inherited CTM (`cm`) transforms and clipping paths (`W n`).

## 2. Architecture Options Considered

| Option                                              | Approach                                                                                                                                                                                                                                                       | Pros                                                                                                            | Cons / Risks                                                                                                                                |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. PDFium Object API (`FPDFPageObj_*`)**          | Use PDFium's `FPDFPageObj_NewTextObj`, `FPDFText_LoadFont`, `FPDFPage_RemoveObject`, `FPDFPage_GenerateContent` inside the Worker.                                                                                                                             | Already available in prebuilt `pdfium.wasm`; handles xref/stream serialization cleanly; zero extra binary size. | No automatic paragraph reflow; editing existing subsetted CJK text objects requires replacing the object with a newly loaded TrueType font. |
| **B. Rust Content-Stream Rewriter (`vellum-core`)** | Extend `crates/vellum-core/src/content_stream.rs` to parse full graphics state (`q/Q/cm/BT/ET/Tf/Tm/TJ`) and rewrite streams.                                                                                                                                  | Full control over stream operators; already proven for character-level redaction (`Phase 12`).                  | Re-implementing font subsetting, CMap encoding, and layout reflow in Rust is a multi-quarter engine effort.                                 |
| **C. Hybrid (Recommended for Vellum)**              | Combine **PDFium `FPDFPageObj_*`** for bounded-box text/image replacement + **Vellum `WebFontLoader` (`fonts.json`)** for CJK font loading + **DOCX/Office round-trip** (`DocxDocumentAdapter` → `docx-pdf-export.ts`) when rich paragraph reflow is required. | Pragmatic, maintainable, reuses existing Phase 15–16 infrastructure, keeps bundle size small.                   | True arbitrary multi-column PDF paragraph reflow remains out of scope for v1/v2.                                                            |

## 3. Recommended Rollout Path

1. **Stage 1 (Low Risk — Image & Bounding-Box Text Replace)**: Expose Worker RPCs wrapping `FPDFPage_RemoveObject` + `FPDFPageObj_NewImageObj` / `FPDFPageObj_CreateTextObj` using embedded fallback fonts for single-line/fixed-box edits.
2. **Stage 2 (Medium Risk — Paragraph Box Heuristic)**: Group vertically adjacent `TextSpan` lines within a column tolerance into an editable overlay box, re-wrap with Canvas text metrics, and commit as replacement text objects.
3. **Stage 3 (Out of Scope for Lightweight SDK)**: Full DTP-grade multi-page PDF reflow and arbitrary vector path editing.
