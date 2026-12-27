# XFA to AcroForm Conversion Summary (`#1119`)

`convertXfaToAcroFormPdf()` returns a separate, privacy-safe `summary` field alongside the existing detailed fields (`bytes`, `convertedCount`, `warnings`). Host applications can share `summary` to inspect conversion coverage without exposing form contents.

## Target Field Criteria

- **Included as convertible target fields (`targetCount`)**:
  - Named template `<field name="...">` elements parsed by `parseXfaXml()` (including expanded repeating rows from matching `<xfa:datasets>` leaves).
  - Unmatched `<xfa:datasets>` leaf elements emitted as read-only text fields.
  - Template `<field>` elements counted as excluded (below) so that `convertedCount + excludedCount + unknownCount === targetCount` whenever all counts are known.
- **Excluded fields (`excludedCount`)**:
  - Template `<field>` elements without a non-empty `name` attribute.
  - Self-closing template `<field .../>` elements ignored by the template field scanner.
  - Comments (`<!-- ... -->`) and CDATA sections are stripped before scanning so inactive markup is never counted.
- **Verified converted fields (`convertedCount`)**:
  - Re-read directly from the generated PDF buffer's catalog `/AcroForm /Fields` unique indirect reference count.
  - Returns `null` if the generated PDF cannot be re-parsed or does not declare `/AcroForm /Fields`.
- **Unknown counts (`null`, never defaulted to `0`)**:
  - If an `/XFA` marker exists in the input PDF but XML cannot be extracted, or lacks a recognized `<template>` / `<xfa:datasets>` root, `targetCount`, `excludedCount`, and `unknownCount` are `null`.
  - If `<template>` or `<field>` tags are unclosed/malformed, or if the generated PDF field count cannot be verified, affected counts remain `null`.

## Status Semantics

| `status`        | `passthrough` | Meaning                                                                                                              |
| --------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `"complete"`    | `false`       | Rewritten PDF with `targetCount > 0`, `convertedCount === targetCount`, `excludedCount === 0`, `unknownCount === 0`. |
| `"partial"`     | `false`       | Rewritten PDF with `excludedCount > 0`, `unknownCount > 0`, or `convertedCount < targetCount`.                       |
| `"passthrough"` | `true`        | Original PDF bytes returned unchanged with `/XFA` preserved (`convertedCount === 0`).                                |
| `"unknown"`     | `false`       | Rewritten PDF where core counts could not be fully verified (`null` fields present).                                 |

Additional non-PII diagnostic counters:

- `fallbackLayoutCount`: converted fields placed using the automatic 2-column grid layout (no coordinates in XFA template).
- `defaultedChoiceCount`: choice fields whose XFA `<items>` list was missing and defaulted to a single option.
- `overflowPageCount`: extra pages added to fit converted fields.
- `warningCount`: count of detail entries in `warnings` (strings are omitted from `summary`).

## Privacy Guarantee

`XfaConversionSummary` contains only enum strings, booleans, integers, and `null`. It never includes:

- Field names or XML paths
- User input values or override values
- Raw warning messages
