# WASM Bridge Audit (`#1160`)

- **Audited commit baseline**: `3de5076` (updated from original report at `2b591a5`)
- **Slice**: Phase 98-5 (`#2159`, closing `#1160`)
- **Scope**: `packages/core/src/worker/office-wasm-bridge.ts`, `packages/core/src/worker/binary-wasm-bridge.ts`, `packages/core/src/worker/binary-wasm-extra.ts`, `packages/core/src/worker/compute-wasm-bridge.ts`, `packages/core/src/worker/office-worker.ts`

## Summary Decision

1. **Keep all exported public symbols intact** — `packages/core/src/index.ts` re-exports `*` from `office-wasm-bridge.js` and `binary-wasm-bridge.js`. Removing exports would be a breaking SDK change.
2. **OOXML stream parsers (DOCX / PPTX / XLSX) are actively wired and executed** inside `office-worker.ts` once `init-wasm` resolves `loadVellumCoreModule()` and calls `setOfficeWasmModule(mod)` (`office-worker.ts:61-62`).
3. **Binary/compute helpers are wired at call sites, but `setBinaryWasmModule(mod)` is only invoked inside `office-worker.ts:63`**. Because module variables are isolated per JS realm/thread:
   - Calls executing inside `office-worker.ts` (ZIP raw inflate via `office-zip.ts`, RGBA visual diff via `diff-rgba`) **do execute WASM** when input meets the threshold (`32 KiB`).
   - Calls executing on the main thread or PDF Worker (TIFF, DICOM, DXF, text line diff, PDF crypto/GC/PNG predictor/zlib inflate) **currently execute the pure TypeScript fallback** in default runtime configurations.
4. **Do NOT remove dead-looking shims or enable main-thread `setBinaryWasmModule` inside this slice**:
   - `diffRgbaWithWasm` and `decodeTiffPageWithWasm` are retained for public API compatibility and fallback safety (primary paths use zero-JSON binary exports `diffRgbaHeatmapWithWasm` and `decodeTiffPageRgbaWithWasm`).
   - `dxf_types.rs` now includes `rename_all_fields = "camelCase"` (`crates/vellum-core/src/dxf_types.rs:25`) and `#[serde(rename = "lwpolyline")]` (`dxf_types.rs:67`), resolving the earlier `lwPolyline` / `start_deg` serialization mismatches noted at `2b591a5`. MTEXT formatting parity should still be explicitly tested with real fixtures before wiring `setBinaryWasmModule` on the main thread.
   - Wiring `setBinaryWasmModule(mod)` inside `pdfium-runtime.ts` (which already loads `vellum_core.wasm` at line 83) is intentionally deferred to a dedicated PDF-worker parity slice so crypto/inflate/GC outputs are verified byte-for-byte in Chromium.

## Bridge Function Inventory

### 1. `office-wasm-bridge.ts` (Default threshold: `64 KiB`)

| Export                           | Caller(s)                                   | Thread where `setOfficeWasmModule` runs | Runtime Status                               | Decision                           |
| -------------------------------- | ------------------------------------------- | --------------------------------------- | -------------------------------------------- | ---------------------------------- |
| `parseXlsxSharedStringsWithWasm` | `office-wasm-helpers.ts` → `xlsx-parser.ts` | Office Worker (`office-worker.ts:62`)   | **Active** (when XML ≥ 64 KiB & WASM loaded) | Keep (verified by Phase 98-5 test) |
| `parseXlsxSheetWithWasm`         | `office-wasm-helpers.ts` → `xlsx-parser.ts` | Office Worker (`office-worker.ts:62`)   | **Active** (when XML ≥ 64 KiB & WASM loaded) | Keep (verified by Phase 98-5 test) |
| `parseDocxStreamWithWasm`        | `office-wasm-helpers.ts` → `docx-parser.ts` | Office Worker (`office-worker.ts:62`)   | **Active** (when XML ≥ 64 KiB & WASM loaded) | Keep (verified by Phase 98-5 test) |
| `parsePptxSlideWithWasm`         | `office-wasm-helpers.ts` → `pptx-parser.ts` | Office Worker (`office-worker.ts:62`)   | **Active** (when XML ≥ 64 KiB & WASM loaded) | Keep (verified by Phase 98-5 test) |
| `runOoxmlWithWasmFallback`       | `office-wasm-helpers.ts`                    | Office Worker                           | **Active**                                   | Keep                               |

### 2. `binary-wasm-bridge.ts` (Default threshold: `32 KiB`)

| Export                      | Caller(s)                                         | Thread where called  | Runtime Status                                                      | Decision                                  |
| --------------------------- | ------------------------------------------------- | -------------------- | ------------------------------------------------------------------- | ----------------------------------------- |
| `encryptRc4WithWasm`        | `binary-wasm-helpers.ts` → `pdf-crypto.ts`        | Main / PDF Worker    | Inactive in default runtime (thread-local gap)                      | Keep; wire after PDF-worker parity slice  |
| `encryptAesCbcWithWasm`     | `pdf-aes-crypto.ts`, `pdf-aes-crypto-internal.ts` | Main / PDF Worker    | Inactive in default runtime (thread-local gap)                      | Keep; wire after PDF-worker parity slice  |
| `diffRgbaWithWasm`          | Direct public export only                         | —                    | **Superseded** by `diffRgbaHeatmapWithWasm`                         | Retain export for semver compatibility    |
| `diffTextLinesWithWasm`     | `binary-wasm-helpers.ts`                          | Main / caller thread | Inactive in default runtime (thread-local gap)                      | Keep; requires caller-thread init         |
| `decodeTiffPageWithWasm`    | `binary-wasm-helpers.ts` (secondary fallback)     | Main / caller thread | Secondary fallback behind `decodeTiffPageRgbaWithWasm`              | Retain export as JSON fallback            |
| `applyDicomLut16WithWasm`   | `binary-wasm-helpers.ts` → `dicom-adapter.ts`     | Main / caller thread | Inactive in default runtime (thread-local gap)                      | Keep; wire after DICOM parity suite       |
| `parseDxfStreamWithWasm`    | `binary-wasm-helpers.ts` → `dxf-parser.ts`        | Main / caller thread | Inactive (thread-local gap); `lwpolyline`/`camelCase` fixed in Rust | Keep; verify MTEXT parity before enabling |
| `runBinaryWithWasmFallback` | `binary-wasm-helpers.ts`, `pdf-aes-crypto*.ts`    | Office Worker & Main | Active in Office Worker                                             | Keep                                      |

### 3. `binary-wasm-extra.ts`

| Export                       | Caller(s)                                                             | Thread where called  | Runtime Status                                  | Decision                              |
| ---------------------------- | --------------------------------------------------------------------- | -------------------- | ----------------------------------------------- | ------------------------------------- |
| `diffRgbaHeatmapWithWasm`    | `binary-wasm-helpers.ts` → `document-diff.ts` → `office-worker.ts:76` | Office Worker        | **Active** (when buffer ≥ 32 KiB & WASM loaded) | Keep                                  |
| `decodeTiffPageRgbaWithWasm` | `binary-wasm-helpers.ts` → `tiff-adapter.ts`                          | Main / caller thread | Inactive (thread-local gap)                     | Keep; preferred binary path over JSON |
| `inflateRawWithWasm`         | `office-zip.ts:99`                                                    | Office Worker & Main | **Active in Office Worker**                     | Keep                                  |
| `inflateZlibWithWasm`        | `pdf-flate-inflate.ts:324`                                            | Main / PDF Worker    | Inactive (thread-local gap)                     | Keep                                  |
| `analyzePdfGcWithWasm`       | `pdf-optimizer-gc.ts:199`                                             | Main / PDF Worker    | Inactive (thread-local gap)                     | Keep                                  |

### 4. `compute-wasm-bridge.ts`

| Export                        | Caller(s)                  | Thread where called  | Runtime Status              | Decision |
| ----------------------------- | -------------------------- | -------------------- | --------------------------- | -------- |
| `bilinearDownsampleWithWasm`  | `pdf-image-optimize.ts:23` | Main / PDF Worker    | Inactive (thread-local gap) | Keep     |
| `unfilterPngRowsWithWasm`     | `pdf-png-predictor.ts:70`  | Main / PDF Worker    | Inactive (thread-local gap) | Keep     |
| `decodeDicomRleFrameWithWasm` | `dicom-rle.ts:146`         | Main / caller thread | Inactive (thread-local gap) | Keep     |
| `computeHash2BWithWasm`       | `pdf-aes-crypto.ts`        | Main / PDF Worker    | Inactive (thread-local gap) | Keep     |
| `decodeTiffLzwWithWasm`       | `tiff-lzw.ts`              | Main / caller thread | Inactive (thread-local gap) | Keep     |
| `decodeTiffCcittWithWasm`     | `tiff-ccitt.ts`            | Main / caller thread | Inactive (thread-local gap) | Keep     |

## Verification Coverage

Automated verification in `packages/core/tests/phase98-5-canvas-img-caps-wasm-audit.test.ts` checks:

- Real document open paths for DOCX, PPTX, and XLSX execute the **TypeScript fallback** when `setOfficeWasmModule(null)`.
- Real document open paths for DOCX, PPTX, and XLSX invoke the **Rust/WASM exports** when `setOfficeWasmModule(mockMod)` is registered and XML size ≥ `DEFAULT_OOXML_WASM_THRESHOLD_BYTES`.
- `diffRgbaBuffersWithFallback` invokes `diffRgbaHeatmapWithWasm` when `setBinaryWasmModule(mockMod)` is registered and buffer size ≥ `DEFAULT_BINARY_WASM_THRESHOLD_BYTES`.
- `parseDxfEntitiesWithFallback` remains on TypeScript fallback when `registeredBinaryModule` is `null` (default main-thread state) or when complex entities (`DIMENSION`, `LEADER`, `POLYLINE`) appear.
- `runOoxmlWithWasmFallback` and `runBinaryWithWasmFallback` deterministically report `source: "wasm"` vs `source: "ts-fallback"`.

## Follow-up Work (Out of Scope for Phase 98-5)

- Wire `setBinaryWasmModule(mod)` in `pdfium-runtime.ts` after verifying byte-exact parity for RC4, AES-CBC, Hash 2.B, zlib inflate, PNG unfilter, bilinear downsample, and PDF GC analysis.
- Verify DXF `MTEXT` formatting-code stripping parity between `crates/vellum-core/src/dxf_stream.rs` and `packages/core/src/adapters/dxf-text.ts` before enabling main-thread WASM registration.
- Verify TIFF uncompressed RGBA page parity between `crates/vellum-core` and `packages/core/src/adapters/tiff-tiles.ts`.
