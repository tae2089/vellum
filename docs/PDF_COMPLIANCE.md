# Interpreting PDF/A and PDF/UA checks

Use `summarizePdfCompliance` from `@vellum-sdk/core` or `@vellum-sdk/core/compliance` to decide which checks need review. A pass covers the eight checks below. For formal certification, use a validator for the required standard and conformance level.

```ts
import { summarizePdfCompliance, type PdfComplianceReport } from "@vellum-sdk/core";

export function review(report: Partial<PdfComplianceReport>) {
  const summary = summarizePdfCompliance(report);
  return {
    reviewForArchiving: summary.pdfa !== "pass",
    reviewForAccessibility: summary.pdfua !== "pass",
    sharedChecks: summary.checks,
  };
}
```

Run this on the result of `await engine.validateCompliance()` or `validatePdfCompliance(bytes)`. For sharing, serialize only `summary.checks`. Each entry has a fixed code and status, for example `{"code":"PDFUA_LANGUAGE","status":"unknown"}`. Keep the source report, metadata values and detailed messages local.

## Scope

| Code                  | Evidence used by the SDK                                      | Outside this check                                                       |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PDFA_XMP`            | XMP packet marker                                             | Full XML schema and metadata consistency                                 |
| `PDFA_ID`             | Both PDF/A identification strings present                     | Validity of the declared part or conformance level                       |
| `PDFA_OUTPUT_INTENTS` | Output intent entry                                           | ICC profile validity or color fidelity                                   |
| `PDFA_FONT_EMBEDDING` | Font or descriptor counts and embedded font stream references | Complete glyph coverage, font licensing and actual font program validity |
| `PDFUA_STRUCTURE`     | Structure tree root entry                                     | Reading order and completeness of the tag tree                           |
| `PDFUA_MARKED`        | Marked flag in mark information                               | Correct tagging of every content item                                    |
| `PDFUA_LANGUAGE`      | Language entry                                                | Correct language or language changes within a document                   |
| `PDFUA_FIGURE_ALT`    | Figure tags with alternative text entries                     | Quality, meaning and accuracy of the description                         |

## Status and compatibility

- `pass` means the available evidence satisfied this check.
- `fail` means the SDK found a failing condition.
- `not-applicable` means the SDK checked for fonts or figures and counted zero targets.
- `unknown` means evidence is missing or incomplete. This includes missing fields in partial reports, inconsistent counts, and checks named by the optional `unavailableChecks` field. A filtered XML metadata stream leaves the XMP and identification checks unknown. Empty input, encrypted input and unresolved object streams can prevent all checks.

`counts` counts checks by status, once per check. `pdfa` and `pdfua` summarize their respective checks. `overall` combines both profiles. A failure takes precedence over an unknown. An unknown prevents a pass. Nonapplicable checks do not block a pass. For example, missing language evidence leaves the accessibility result unknown even when all other applicable checks pass.

The legacy `isPdfaCompliant`, `isPdfuaCompliant`, `issues` and measurements remain available. The original booleans can be true when evidence is incomplete. Use the new summary for decisions involving partial reports. If your integration omitted a check but supplied a placeholder value, include its code in `unavailableChecks`. Old reports without this information cannot reliably distinguish a placeholder from a measurement.

## Dictionary limits and scanner selection

The tag scanner reads each outer dictionary once, including nested arrays and dictionaries. Each dictionary may occupy up to 1,048,576 bytes including its delimiters. The outer dictionary counts as level 1, and the maximum nesting level is 64. Exceeding either limit discards the partial results. All eight checks are `unknown`, both legacy compliance flags are false and the issue list is empty.

Rebuild and deploy the matching `vellum_core.mjs` and `vellum_core.wasm` together to use the native checker in the dedicated Worker. Older builds without the export use the TypeScript implementation. The Worker also uses TypeScript for inputs containing `/Prev`, `/ObjStm` or `/XRef` because the native scanner reads physical object definitions, including earlier revisions. Use the SDK for these documents. The native Rust function alone does not resolve revisions.

## Tagged PDF object streams

For indexed PDF object streams, the SDK checks the current objects selected by the cross-reference entries. It supports unfiltered and Flate-compressed object streams under the same decoding limits as PDF conversion. An unsupported encoding, an incomplete index or a decoding limit leaves all eight checks unknown. The SDK does not infer that there are zero figures from a missing object. A separate filter on the XML metadata stream can still leave the two XMP checks unknown.

Within a figure, a marked-content reference dictionary (`/K`) or an attribute dictionary (`/A`) can precede the figure's own `/Alt` entry. Only an entry belonging to that figure counts. For a readable figure with no such entry the result is `fail`.
