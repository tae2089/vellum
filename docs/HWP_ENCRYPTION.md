# HWP Encrypted Export Policy

This document specifies how Vellum handles password-protected HWP / HWPX / HML exports (`packages/core/src/worker/hwp-export-ops.ts`, `packages/ui/src/components/hwp-editor.ts`, Issue `#1183`).

## 1. Fail-Closed Encryption Contract

When `exportHwpDocument(doc, options)` receives a non-empty `options.password` (`password.length > 0`):

- **HML (`format: "hml"`)**: Rejected immediately with `VellumError("PAGE_OPERATION_FAILED", ...)`. `@rhwp/core`'s HML writer does not support encryption, so plaintext bytes are never returned.
- **HWP / HWPX without encryption support**: If the engine instance exposes neither `export<Format>WithPassword()` nor `export<Format>WithPasswordAndReport()`, export fails closed with `VellumError("PAGE_OPERATION_FAILED", ...)`. It never falls back to `export<Format>()` or `export<Format>WithReport()`.
- **Empty password (`""` or `undefined`)**: Export proceeds unencrypted and returns `encrypted: false`. Callers can always distinguish encrypted from unencrypted output without inspecting bytes.
- **Passwords are never trimmed**: Any non-empty string (including leading/trailing whitespace) is treated as a requested password and is never written into error messages, `details`, or logs.

## 2. Result Metadata (`encrypted: boolean`)

Every `HwpExportResult` includes:

```ts
export interface HwpExportResult {
  format: HwpExportFormat;
  bytes: Uint8Array;
  contentLoss: HwpContentLossReport | null;
  encrypted: boolean;
}
```

- `encrypted: true` only when the engine encrypted output via `WithPassword` or `WithPasswordAndReport`.
- `encrypted: false` for plaintext exports (HML, or HWP/HWPX with no password).
- Propagated unchanged across the dedicated HWP Web Worker (`hwp-worker.ts` → `hwp-worker-client.ts` → `HwpWasmDocumentAdapter`).

## 3. Password Encryption + Content-Loss Report Policy

When both `options.password` (non-empty) and `options.includeReport: true` are requested on HWP or HWPX:

1. **Preferred path (`@rhwp/core` 0.9.3+)**: Calls `exportHwpWithPasswordAndReport(password)` or `exportHwpxWithPasswordAndReport(password)`. Both encryption and the content-loss report are returned together (`encrypted: true`, `contentLoss: { items, raw }`). The `DocumentExport` WASM handle is always released via `handle.free()` in a `finally` block.
2. **Fallback when combined API is absent**: If an older or stub engine exposes `export<Format>WithPassword()` but not `export<Format>WithPasswordAndReport()`, Vellum calls `export<Format>WithPassword(password)` and returns `{ encrypted: true, contentLoss: null }`. Encryption is preserved (never downgraded to plaintext), and `contentLoss: null` signals to `<vellum-hwp-editor>` to display `hwpContentLossUnavailable` rather than silently implying zero warnings.
3. **When no encrypted export method exists**: Fails closed with `VellumError("PAGE_OPERATION_FAILED", ...)`.

When `options.password` is non-empty and `options.includeReport` is falsy:

- Prefers `export<Format>WithPassword(password)` and returns `{ encrypted: true, contentLoss: null }`.
- If only `export<Format>WithPasswordAndReport(password)` is exposed, invokes it, releases the WASM handle in `finally`, and returns `{ encrypted: true, contentLoss: null }`.

## 4. `<vellum-hwp-editor>` UI Rules

- **Format selector**: Lets users pick `HWP`, `HWPX`, or `HML` explicitly before entering a password.
- **Unsupported format (`HML`)**: Disables both password inputs, clears any entered values, and displays the localized `hwpPasswordUnsupportedHml` notice. Clicking the `HML` export button while a password is typed switches the selector to `HML`, clears both password fields, shows the warning, and blocks emitting `hwp-export`.
- **Password confirmation**: Requires the password and confirmation fields to match before emitting `hwp-export` for HWP/HWPX. A mismatch shows `hwpPasswordMismatchError` and blocks export without emitting the event.
- **Clear-after-export**: Both password fields are kept outside Lit reactive state and cleared synchronously before dispatching `hwp-export` (covering both success and host failure), on `hwp-export-pdf`, when switching to `HML`, via `setExportError()`, and in `disconnectedCallback()`.
- **Encryption status feedback**: Hosts can call `editor.setExportResult(requestId, result)` (preferred) to display both the content-loss report and whether the output was encrypted (`encrypted: true` / `false`), or keep calling the legacy `editor.setExportReport(requestId, result.contentLoss)`.
