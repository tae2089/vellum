# Vellum Performance Benchmarks

Baseline measurements collected via `pnpm bench:pdf` ([`scripts/run-perf-benchmark.mjs`](../scripts/run-perf-benchmark.mjs)) on `2026-12-24` (macOS, local Vite dev server with COOP/COEP headers, Playwright `chromium` and `webkit`).

Current PDF reports include each of the four jump targets, its elapsed time, and whether the target page already had a rendered canvas. Each browser starts with a fresh context and renders page 1 before measuring the jumps. There are no separate warm-up jumps and page 1 load time is reported separately. The jump summary reports the mean and observed maximum for each run. Historical tables use nearest-rank P95, which equaled the maximum with four samples.

## 1 GB+ Streaming & Memory Budget Matrix (`2026-12-29`, `#3970`–`#3974`)

| Format                                       | Strategy                                                                                                                                | Max Resident Budget                                                    | Oversized Full-Op Guard                                                                                   | Verification Test                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **PDF** (`Blob`/`File`, HTTP `206`)          | `FPDFAvail_*` chunk LRU (`512 KiB × 64` = `32 MiB`, temporary cap `64 MiB`), `HEAPU32` `4 GiB` offsets                                  | `32 MiB` LRU (`64 MiB` burst)                                          | `STREAMING_MEMORY_LIMIT_EXCEEDED` on `"full"` edits/save (`getPageLinks` & `getFormFields` stay `"page"`) | `packages/core/tests/pdf-1gb-streaming.test.ts`          |
| **PPTX** (ZIP32/ZIP64)                       | Central Directory index + XML-only archive (`deferMedia: true`, `mediaSizes`), per-slide `OfficeMediaLoader` + lazy `PageMedia.load()`  | XML `<= 128 MiB` + 128 MiB bitmap LRU (raw bytes dropped after decode) | `STREAMING_MEMORY_LIMIT_EXCEEDED` on XML entry `> 32 MiB`; oversized clips `> 32 MiB` return `null`       | `packages/core/tests/zip-formats-1gb-streaming.test.ts`  |
| **DOCX** (ZIP32/ZIP64)                       | Central Directory index + XML-only archive (`deferMedia: true`), streaming comment threads, per-page `OfficeMediaLoader`                | XML `<= 128 MiB` + 128 MiB bitmap LRU                                  | `STREAMING_MEMORY_LIMIT_EXCEEDED` on XML entry `> 32 MiB`                                                 | `packages/core/tests/zip-formats-1gb-streaming.test.ts`  |
| **XLSX** (ZIP32/ZIP64)                       | Central Directory index + XML-only archive (`deferMedia: true`), per-sheet `OfficeMediaLoader` (images, bg, bullets, headers, charts)   | XML `<= 128 MiB` + 128 MiB bitmap LRU                                  | `STREAMING_MEMORY_LIMIT_EXCEEDED` on XML entry `> 32 MiB`                                                 | `packages/core/tests/zip-formats-1gb-streaming.test.ts`  |
| **HWPX** (ZIP32/ZIP64)                       | `OfficeDocumentAdapter` direct XML slice read; `HwpWasmDocumentAdapter` slim archive (`BinData/*` cap `64 MiB`, 1×1 PNG stub + warning) | XML `<= 128 MiB` + `64 MiB` media                                      | `STREAMING_MEMORY_LIMIT_EXCEEDED` on oversized XML entry                                                  | `packages/core/tests/zip-formats-1gb-streaming.test.ts`  |
| **TIFF / BigTIFF** (`0x002A`/`0x002B`)       | IFD chain `readSlice` scan + coalesced per-page strip/tile slice decode (up to `4 MiB` batch)                                           | `4`-page LRU (`<= 64 MiB` raw page)                                    | `STREAMING_MEMORY_LIMIT_EXCEEDED` on page `> 64 MiB`                                                      | `packages/core/tests/tiff-dicom-streaming.test.ts`       |
| **DICOM** (multi-frame)                      | Tag scan stopping at `(7FE0,0010)`, uncompressed offset slice & encapsulated item index                                                 | Frame 0 on open + `16`-frame LRU                                       | Per-frame pixel bounds check (`assertDicomPixelBounds`)                                                   | `packages/core/tests/tiff-dicom-streaming.test.ts`       |
| **MSG** (OLE2 CFBF)                          | Header/FAT/Directory `readSlice` reader (coalesced sectors), lazy `37010102` attachment `read()`                                        | Body/metadata only until download                                      | `STREAMING_MEMORY_LIMIT_EXCEEDED` on downloading oversized attachment                                     | `packages/core/tests/ole2-email-streaming.test.ts`       |
| **EML** (MIME)                               | `1 MiB` chunked boundary scanner, lazy byte-range base64/QP/binary attachment `read()`                                                  | Body/headers only until download                                       | `STREAMING_MEMORY_LIMIT_EXCEEDED` on downloading oversized attachment                                     | `packages/core/tests/ole2-email-streaming.test.ts`       |
| **HWP 5.0** (OLE2 CFBF)                      | Streaming CFBF reader + compact repacker (`BinData/*` cap `64 MiB`, 1×1 PNG stub + warning)                                             | Structural `<= 64 MiB` + `64 MiB` BinData                              | `STREAMING_MEMORY_LIMIT_EXCEEDED` on oversized text/structural streams                                    | `packages/core/tests/ole2-email-streaming.test.ts`       |
| **Binary STL** (`3D`)                        | Uniform-stride LOD decimator (`StlStreamDecimator` WASM FFI + TS `readSlice` sampling)                                                  | `<= 1M` triangles WASM / `<= 500K` TS                                  | Deterministic stride decimation warning when `stride > 1`                                                 | `packages/core/tests/continuous-stream-3d-cad.test.ts`   |
| **GLB** (`3D`)                               | Chunk 0 JSON scan + geometry-only `bufferView` slice repack (skips embedded image/texture views)                                        | JSON `<= 32 MiB`, geometry `<= 48 MiB`                                 | `STREAMING_MEMORY_LIMIT_EXCEEDED` on oversized JSON/geometry; texture-skipped warning                     | `packages/core/tests/continuous-stream-3d-cad.test.ts`   |
| **OBJ / IFC / DXF**                          | `4 MiB` UTF-8 `{ stream: true }` chunked line streamer with entity/face/vertex budget caps                                              | `<= 500K` OBJ, `<= 50K` IFC, `<= 100K` DXF                             | Deterministic truncation warning when budget hit (`THUMBNAILIMAGE`/`OBJECTS` skipped)                     | `packages/core/tests/continuous-stream-3d-cad.test.ts`   |
| **Raster Image** (`PNG`/`JPEG`/`WebP`/`GIF`) | 64 KiB header + JPEG marker hop scan (`image-stream-header.ts`), zero-copy `Blob` `createImageBitmap` + opt-in `allowDownsample`        | Zero full-file `Uint8Array` copy (`Blob`); Range capped at `100 MiB`   | `RENDER_FAILED` (`IMAGE_TOO_LARGE`) default; `STREAMING_MEMORY_LIMIT_EXCEEDED` on `> 100 MiB` Range       | `packages/core/tests/all-formats-1gb-oom-matrix.test.ts` |

> **OOM-Zero Coverage (`#3970`–`#3974`)**: All 17 built-in formats (`PDF`, `PPTX`, `DOCX`, `XLSX`, `HWPX`, `HWP 5.0 OLE2`, `TIFF`, `BigTIFF`, `DICOM`, `MSG`, `EML`, `Binary STL`, `GLB`, `OBJ`, `IFC`, `DXF`, `PNG/JPEG/WebP/GIF`) opt into `supportsRandomAccess = true` across `createDefaultAdapters()` and individual adapters, verified at `>= 1.05 GiB` with `0` `readAll()` full-buffer allocations or deterministic `VellumError` guards.

## 3D Z-Buffer Rasterizer & Plane Clipping Rust WASM (`2026-12-29`, `#3931`, `#3933`, `#3935`, `#3937`)

Measured on `2026-12-29` (macOS, Node.js, real `vellum_core.wasm` **`2,723,171` bytes / `2.60 MiB`**, built with `opt-level = 2` + `emcc -O2`, `overflow-checks = true`, `panic = "abort"`, `lto = "fat"`). Head-to-head TS vs Rust WASM (including `ArrayBuffer.slice` copy for Transferable RPC):

| Case                            | TS Median (ms) | Rust WASM (+copy) Median (ms) |   Speedup |
| ------------------------------- | -------------: | ----------------------------: | --------: |
| **50k faces `640×480`**         |           6.72 |                      **3.74** | **1.80×** |
| **50k faces `1280×960`**        |          14.15 |                      **6.88** | **2.06×** |
| **50k faces `2560×1920`**       |          52.99 |                     **16.58** | **3.20×** |
| **50k faces `Clip+2560×1920`**  |          30.58 |                      **8.54** | **3.58×** |
| **500k faces `2560×1920`**      |          75.62 |                     **39.04** | **1.94×** |
| **500k faces `Clip+2560×1920`** |         108.81 |                     **27.62** | **3.94×** |

## 3D Parsers (STL · OBJ · glTF · GLB) Rust WASM + Worker (`2026-12-29`, `#3932`, `#3934`, `#3936`, `#3938`)

Measured on `2026-12-29` (macOS, Node.js `--expose-gc`, real `vellum_core.wasm` **`2,782,178` bytes / `2.65 MiB`**, `+59,007` bytes over Phase 1). End-to-end `Model3dDocumentAdapter({ preferWorker: true }).load()` (dedicated Worker WASM parse + `V3M1` flat typed-array Transferable return, without lazy `getMesh()` materialization) vs pure TS `parseStlMesh` / `parseObjMesh` / `parseGlbMesh`:

| Case                        | Size (MB) | TS Median (ms) | Worker WASM Median (ms) |   Speedup | TS JS Heap Δ (MB) | Worker WASM JS Heap Δ (MB) | Heap Saved |
| --------------------------- | --------: | -------------: | ----------------------: | --------: | ----------------: | -------------------------: | ---------: |
| **Binary STL `500k faces`** |     23.84 |          94.79 |               **25.84** | **3.67×** |           +197.92 |                  **+0.06** | **100.0%** |
| **ASCII STL `50k faces`**   |      5.56 |          49.38 |               **17.05** | **2.90×** |            +48.01 |                  **+0.03** |  **99.9%** |
| **OBJ `500k faces`**        |     14.51 |         181.25 |               **49.93** | **3.63×** |            +98.20 |                  **+0.02** | **100.0%** |
| **GLB `500k faces`**        |      8.60 |          53.47 |               **12.36** | **4.33×** |           +118.95 |                  **+0.02** | **100.0%** |

## XLSX Rust WASM-Only Cutover (`2026-12-29`, `#3872`–`#3875`)

Measured on `2026-12-29` (macOS, Node.js, 5 warmups + 15 rounds, realistic 20,000-cell DEFLATE-compressed XLSX `137 KB` with styles, custom number formats, dates, formulas, and shared strings) using `vellum_core.wasm` (**`1,480,627` bytes / `1.41 MiB`**, within the `<= 1.5 MiB` budget):

| Path                                                                     | 20k-Cell Parse Median (ms) | Relative to Pre-Cutover WASM |       Transfer / Decode Share | Notes                                                                                 |
| ------------------------------------------------------------------------ | -------------------------: | ---------------------------: | ----------------------------: | ------------------------------------------------------------------------------------- |
| **Pre-cutover hybrid WASM** (`sheetXml` JSON FFI + TS ZIP/styles/numfmt) |                      83.70 |               100.0% (1.00×) |                             — | Removed in `#3875`.                                                                   |
| **Rust full XLSX (`VXW1` binary + direct `Map` hydrate)**                |    **39.25** _(min 36.16)_ |   **46.9% (`2.13×` faster)** | **12.7%** _(`1.16 MB` frame)_ | Single FFI call from ZIP bytes; zero-allocation `CellStyleKey` dedup; no TS fallback. |

- End-to-end `pnpm bench:office` (cold Node `worker_threads` spawn + WASM init + mock Canvas calls + search): XLSX 20k-cell CJK wrap (`775 KB`, 5 pages) mock Canvas p0 `26 ms`, search `21 ms`, `1` hit.

### Large-Sheet XLSX Optimization (`2026-12-29`, `perf/xlsx-wasm-large-sheet-opt`)

Follow-up optimization targeting `120k`–`200k` cell sheets (`format_general_number` integer fast path, O(1) UTF-8 slicing in `XmlStreamTokenizer`, zero-allocation `XlsxCellMap` with SplitMix64 hashing & pre-sizing, `Cow<'static, str>` `raw_type`, skip `cell_ref` allocation on `VXW1`, single `f64` parse in `format_xlsx_number_val`, `Arc<str>` `font_name`, and aligned typed-array + row-prefix caching in `decodeXlsxWorkbookBinary`). `vellum_core.wasm`: **`1,491,919` bytes (`1.42 MiB <= 1.5 MiB`)**.

| Case                               | Zip / Raw XML (MB) |        Before (ms) | After Median / Min (ms) | WASM / Decode / Hydrate (ms) |                                 Change |
| ---------------------------------- | -----------------: | -----------------: | ----------------------: | ---------------------------: | -------------------------------------: |
| **XLSX 20k mixed** (2k × 10)       |        0.13 / 0.72 |               39.3 |         **33.0 / 31.3** |             28.8 / 3.7 / 0.3 |                   **-15.9%** (`1.19×`) |
| **XLSX 120k** (20k × 6)            |        0.58 / 4.06 |              241.6 |       **160.8 / 152.3** |           119.7 / 38.1 / 1.7 |                   **-33.4%** (`1.50×`) |
| **XLSX 200k** (20k × 10, cap)      |        0.78 / 6.34 | 434.8 _(357 WASM)_ |       **260.8 / 250.2** |       **178.3** / 83.4 / 2.7 |          **-40.0%** (**WASM `2.00×`**) |
| **XLSX 250k** (25k × 10, over-cap) |        0.97 / 7.98 |              393.5 |       **267.3 / 252.2** |           184.9 / 75.5 / 2.8 | **-32.1%** (`50k` omitted + 1 warning) |

> On `200k` cells, bare V8 `Map.set(key, { row, col })` accounts for `47.8 ms` of the `75–83 ms` JS decode time. Going meaningfully below `200 ms` total on `200k` cells requires replacing eager `Map<string, XlsxCell>` with a lazy/virtual backing (future architectural slice).

### PPTX Rust WASM Cutover (`2026-12-29`, `#3882`–`#3887`)

Measured in Node.js (`--expose-gc`, 3 warmups + 9 rounds) on a 50-slide / 600-shape DEFLATE-compressed deck (`41.2 KB` ZIP, `404.9 KB` raw XML, `roundRect`, fill, stroke, bullet, rich Korean runs) with `vellum_core.wasm` (**`1,355,799` bytes / `1.29 MiB`**, built with `opt-level = "z"` + `emcc -Oz`). All legacy TS parser files remain in-repo for side-by-side comparison.

| Case                                                                                | Slides / Shapes | Zip / Raw XML (KB) |                    TS Median / Min (ms) | Rust WASM Median / Min (ms) |                      Speedup |
| ----------------------------------------------------------------------------------- | --------------: | -----------------: | --------------------------------------: | --------------------------: | ---------------------------: |
| **PPTX 50-slide styled deck** (`roundRect`, fill, stroke, bullet, rich Korean runs) |        50 / 600 |       41.2 / 404.9 | 69.39 / 62.94 _(baseline #3882: 60.07)_ |           **41.97 / 41.73** | **1.65×** _(1.43× vs #3882)_ |

### DOCX Rust WASM Cutover (`2026-12-29`, `#3889`–`#3894`)

Measured in Node.js (`--expose-gc`, 3 warmups + 9 rounds) on a 1,000-paragraph / 20-table DEFLATE-compressed document (`3.9 KB` ZIP, `186.2 KB` raw XML, Korean/English mix) with `vellum_core.wasm` (**`1,425,468` bytes / `1.36 MiB <= 1.5 MiB`**, built with `opt-level = "z"` + `emcc -Oz`). All legacy TS parser files remain in-repo for side-by-side comparison.

| Case                                                  | Blocks | Zip / Raw XML (KB) |                    TS Median / Min (ms) | Rust WASM Median / Min (ms) |                      Speedup |
| ----------------------------------------------------- | -----: | -----------------: | --------------------------------------: | --------------------------: | ---------------------------: |
| **DOCX 1,000 paras + 20 tables** (Korean/English mix) |  1,020 |        3.9 / 186.2 | 47.68 / 46.40 _(baseline #3889: 45.28)_ |           **19.06 / 18.63** | **2.50×** _(2.38× vs #3889)_ |

## Latest Summary (`2026-12-26`, WASM Hot Paths, 100 MB+ Streaming & Bundle Slimming)

1. **Bundle Slimming** (`@vellum-sdk/ui/viewer` subpath export, lazy modals/Tools Hub sub-panels, lazy `pdf-signing.js`, lazy `@vellum-sdk/core/layers` & `@vellum-sdk/core/attachments`):
   - `apps/demo-react` `index-*.js`: `646.27 kB` (gzip `185.00 kB`) → **`499.49 kB` (gzip `147.61 kB`)** (**`-146.78 kB` / `-22.7%` raw, `-20.2%` gzip**).
   - `apps/demo-vue` `index-*.js`: **`340.91 kB` (gzip `102.79 kB`)**.
2. **Phase 38/39 Rust WASM Hot Paths Wired**: Connected `office-wasm-helpers.ts` and `binary-wasm-helpers.ts` into `xlsx`, `docx`, `pptx`, `document-diff`, `tiff`, `dicom`, `dxf`, and `pdf-crypto` with seamless TS fallback; `office-worker.ts` now registers both Office and Binary WASM bridges lazily via cached `initOfficeWasmOffThread()`.
3. **100 MB+ Support & Memory Headroom**: Raised `-sMAXIMUM_MEMORY` in `native/build-wasm.sh` from `256 MiB` to **`512 MiB`**, added chunked `File.slice()` reader (`readBlobInChunks`, 4 MiB slices > 8 MiB), freed `ProgressivePdfLoader` chunk cache immediately after assembly, and exposed `maxDocumentBytes` across `EngineOptions`, `<vellum-viewer>` (`max-document-bytes`), React, and Vue.

| Browser      | 500p TTFP (ms) |  Jump Avg / P95 (ms) | LRU | Plain / Regex (ms) | 500p / 20.6 MB Heap (MB) |  Local / Range TTFP (ms) | `save` / `verify` / `compliance` / `opt` / `pdfa` (ms) |
| ------------ | -------------: | -------------------: | --: | -----------------: | -----------------------: | -----------------------: | -----------------------------------------------------: |
| **chromium** |  **99** (←107) |   **7 / 10** (←8/10) |   2 |              9 / 5 |        **22.03** / 37.77 |   **83 / 88** (←116/106) |     **154 / 12 / 86 / 123 / 91** (←163/13/101/133/113) |
| **webkit**   | **111** (←162) | **15 / 23** (←21/31) |   2 |            19 / 16 |                n/a / n/a |   **98 / 97** (←116/130) |       **114 / 17 / 82 / 178 / 80** (←139/20/98/213/94) |
| **firefox**  | **138** (←303) | **12 / 16** (←24/31) |   2 |              9 / 7 |                n/a / n/a | **119 / 119** (←149/195) |    **147 / 16 / 93 / 180 / 112** (←167/20/130/199/129) |

### 109.88 MB High-Res PDF Stress Benchmark (HTTP 206 Range, `maxDocumentBytes: 256 MiB`)

Default `100 MiB` cap cleanly rejects `109.88 MB` with `VellumError("FETCH_FAILED")`. With `maxDocumentBytes: 256 MiB`:

| Browser      | Range TTFP (ms) | Jump (ms) |   Heap Open / After Ops (MB) |  `save` / `verify` / `compliance` / `opt` / `pdfa` (ms) |
| ------------ | --------------: | --------: | ---------------------------: | ------------------------------------------------------: |
| **chromium** |  **142** (←263) | **2 / 2** | **132.56 / 132.56** (0 leak) |  **465 / 185 / 432 / 615 / 434** (←818/218/582/704/484) |
| **webkit**   |  **142** (←359) | **3 / 7** |                          n/a |  **438 / 80 / 425 / 886 / 447** (←540/114/488/1010/518) |
| **firefox**  |  **252** (←487) | **4 / 5** |                          n/a | **575 / 195 / 602 / 927 / 526** (←976/211/841/1181/671) |

### Office Benchmarks (`pnpm bench:office` & Phase 43 Real Rust `vellum_core.wasm` Deflate Stress Suite)

Run `pnpm --filter @vellum-sdk/core build` before either Office benchmark. Both modes use the same XLSX, DOCX and PPTX fixtures and validate the search hit against the fixture's laid-out text.

- `pnpm bench:office` reports `mockCanvasPage0Ms` in Node.js. The timer covers the adapter's first-page layout and drawing calls. The mock estimates text width as seven units per UTF-16 code unit and skips rasterization, image drawing and compositing.
- `pnpm bench:office --browser` reports `browserCanvasPage0WithReadbackMs` in headless Chromium. Install the browser with `pnpm exec playwright install chromium` and make the WASM assets available under `packages/core/assets/wasm`. The timer covers actual Canvas 2D drawing and full pixel readback at scale 1 on page 0, excluding browser startup, viewer UI and display compositing. The run reports its Chromium version.
- Historical `pnpm bench:office` timings from the Node mock Canvas (TS fallback): XLSX (20k cells, 775 KB) **`42 ms`** (← `62 ms`), DOCX (69 KB) **`8 ms`** (← `27 ms`), PPTX (47 KB) **`5 ms`** (← `9 ms`).
- **Deflate-compressed ZIP (`method = 8`, `zlib.deflateRawSync`) — Pure TS vs real Rust `vellum_core.wasm` (`896 KB`, only `+7 KB` over pre-Phase 43 `889 KB`; `512 MiB` max heap, warm runs, `node --expose-gc`, WASM heap `32 MB`)**:
- **Phase 43 (`#1204`–`#1207`) Result**: **5/5 Office stress cases run on Rust WASM** (`counts = { xlsx: 1, docx: 2, pptx: 170 }`).

| Case                                                 | Compressed / Uncompressed (MB) |                      TS Time (ms) |                       Rust WASM Time (ms) |                   Speedup | TS → WASM JS Heap Delta (MB) | WASM Calls / Parity                               |
| ---------------------------------------------------- | -----------------------------: | --------------------------------: | ----------------------------------------: | ------------------------: | ---------------------------: | ------------------------------------------------- |
| **XLSX 120k** (20k × 6 cells)                        |                    0.41 / 3.84 |                             219.6 |                                 **108.5** |                 **2.02×** |              +39.24 → +41.32 | `1` (`120,000` cells exact match)                 |
| **DOCX-A** (5,000 paras + 100 tables)                |                    0.04 / 1.28 | 70.9 _(parse 38.0 / layout 32.9)_ | **45.3** _(parse **14.9** / layout 30.4)_ | **parse 2.55×** _(1.57×)_ |          +37.00 → **+25.96** | `1` (`5,100` blocks, **`282p === 282p`**)         |
| **DOCX-B** (1,000 paras + links + 20×1MB PNG)        |                  20.01 / 20.13 |  23.7 _(parse 21.0 / layout 2.7)_ |  **18.6** _(parse **14.9** / layout 3.7)_ | **parse 1.41×** _(1.27×)_ |          +18.17 → **+11.90** | `1` (`1,000` blocks, **`31p === 31p`**, 20 media) |
| **PPTX-A** (150 slides + 20×1.5MB PNG)               |                  30.11 / 30.39 |                              56.3 |                                  **39.2** |                 **1.44×** | +6.58 / +16.34 _(GC timing)_ | `150` (`1,200` boxes, 20 media exact match)       |
| **PPTX-B** (20 slides, 77 KB/slide, 4,600 textBoxes) |                    0.06 / 1.50 |                              50.0 |                                  **12.1** |                 **4.13×** |           +12.80 → **+6.62** | `20` (`4,600` boxes exact match)                  |

> Note: `DOCX-B` and `PPTX-A` use incompressible deterministic pseudo-random PNG payloads so Deflate keeps real-world ~20 MB / ~30 MB compressed sizes. RSS deltas remained `0.02–0.31 MB` on DOCX/PPTX.

## Prior Summary (`2026-12-25`, After Phase 31 Batches 21–23)

All 3 supported browsers (**Chromium, WebKit, Firefox**) measured via `node scripts/run-perf-benchmark.mjs` with temp-file `setInputFiles(path)` (eliminating CDP buffer serialization distortion) and 5 Worker operations on the 20.6 MB high-resolution image PDF:

| Browser      | 500p TTFP (ms) | Jump Avg / P95 (ms) | LRU Canvases | Plain / Regex Search (ms) | 500p / 20.6 MB Heap (MB) | Local / Range TTFP (ms) | `save` / `verify` / `compliance` / `opt` / `pdfa` (ms) |
| ------------ | -------------: | ------------------: | -----------: | ------------------------: | -----------------------: | ----------------------: | -----------------------------------------------------: |
| **chromium** |             80 |              9 / 20 |           26 |                     9 / 6 |             14.5 / 12.78 |                 67 / 66 |                   611 / **12** / 86 / **120** / **90** |
| **webkit**   |            102 |             14 / 19 |           26 |                   11 / 15 |                n/a / n/a |                 89 / 92 |                           219 / 18 / 88 / 191 / **87** |
| **firefox**  |            111 |             12 / 17 |           26 |                    10 / 6 |                n/a / n/a |               101 / 106 |                         2513 / 18 / 100 / 168 / **95** |

### Phase 31 Before vs After Highlights (20.6 MB High-Res PDF, Chromium)

| Metric                     | Before Phase 31 | After Phase 31 | Improvement      |
| -------------------------- | --------------: | -------------: | ---------------- |
| **`convertToPdfA2b()`**    |        673.8 ms |      **90 ms** | **7.5× faster**  |
| **`optimizeDocument()`**   |        243.3 ms |     **120 ms** | **2.0× faster**  |
| **`verifySignatures()`**   |         45.1 ms |      **12 ms** | **3.8× faster**  |
| **20.6 MB Local TTFP**     |          766 ms |      **67 ms** | **11.4× faster** |
| **20.6 MB Local JS Heap**  |       414.85 MB |   **12.78 MB** | **32× lower**    |
| **500p TTFP (Chromium)**   |           93 ms |      **80 ms** | **-14%**         |
| **500p Jump Avg (WebKit)** |           29 ms |      **14 ms** | **2.1× faster**  |

> Note: `saveMs` reflects PDFium's full uncompressed 20.6 MB stream copy serialization inside WASM. Local JS heap dropped from `414.85 MB` to `12.78 MB` after removing Playwright CDP `setInputFiles({ buffer })` JSON serialization distortion (`#450`).

### Prior Summary (`2026-12-24`, After `#105`)

| Browser      | 500p TTFP (ms) | Jump Avg / P95 (ms) | LRU Canvases | Plain / Regex Search (ms) | 500p Heap (MB) | 20.6 MB Local / Range TTFP (ms) |
| ------------ | -------------: | ------------------: | -----------: | ------------------------: | -------------: | ------------------------------: |
| **chromium** |             93 |             10 / 15 |            8 |                     7 / 9 |          12.78 |                        766 / 59 |
| **webkit**   |            123 |             29 / 31 |           13 |                     5 / 8 |            n/a |                        396 / 83 |

### Before vs After Optimization (`#105`: instant far-scroll + lazy thumbnails + `renderPageNow`)

| Metric                      |     Chromium Before → After |      WebKit Before → After |
| --------------------------- | --------------------------: | -------------------------: |
| **500p Jump Avg (ms)**      | 1317 → **10** (131× faster) | 258 → **29** (8.9× faster) |
| **500p Jump P95 (ms)**      |  1318 → **15** (88× faster) | 268 → **31** (8.6× faster) |
| **500p TTFP (ms)**          |         140 → **93** (-34%) |       177 → **123** (-31%) |
| **500p JS Heap (MB)**       |    20.69 → **12.78** (-38%) |                        n/a |
| **500p Active Canvases**    |                  14 → **8** |                14 → **13** |
| **20.6 MB Range TTFP (ms)** |          99 → **59** (-40%) |        129 → **83** (-36%) |
| **120p Stress E2E**         |           ~8.4s → **0.79s** |           ~2.5s → **1.3s** |

## Initial Baseline (`#87`, Before `#105`)

| Browser      | 500p TTFP (ms) | Jump Avg / P95 (ms) | LRU Canvases | Plain / Regex Search (ms) | 500p Heap (MB) | 20.6 MB Local / Range TTFP (ms) |
| ------------ | -------------: | ------------------: | -----------: | ------------------------: | -------------: | ------------------------------: |
| **chromium** |            140 |         1317 / 1318 |           14 |                     6 / 4 |          20.69 |                       1013 / 99 |
| **webkit**   |            177 |           258 / 268 |           14 |                     7 / 8 |            n/a |                       592 / 129 |

## Phase 46 — PDF 2.0 `computeHash2B` & TIFF LZW/CCITT/Deflate (`#1508`–`#1510`)

Measured on `2026-12-26` (Node.js, warm medians, real `vellum_core.wasm` **`1,001.0 KB`** / `1,025,011 bytes`, only **`+14.2 KB`** over Phase 45 `986.8 KB`; all parity assertions passed):

| Workload                                                | TS / DS Baseline (ms) | Rust WASM (ms) |    Speedup | Notes                                                                      |
| ------------------------------------------------------- | --------------------: | -------------: | ---------: | -------------------------------------------------------------------------- |
| **`computeHash2B`** (5 calls, PDF 2.0 AES-256)          |                580.17 |      **17.65** | **32.87×** | ISO 32000-2 Algorithm 2.B (`sha2` + AES-128 + full buffer zeroize).        |
| **TIFF LZW** (`1024×1024` RGB, `1,499.3 KB → 3.15 MB`)  |                 11.53 |       **7.56** |  **1.53×** | Exact byte parity, MSB-first early-change (`vellum_rs_decode_tiff_lzw`).   |
| **CCITT Group 4** (`1728×2200` 1-bpp)                   |                  3.88 |       **2.45** |  **1.58×** | Exact byte parity, 2D MMR trie decoder (`vellum_rs_decode_tiff_ccitt`).    |
| **CCITT Group 3** (`1728×200` 1-bpp)                    |                  0.61 |       **0.26** |  **2.36×** | Exact byte parity, T.4 1D/2D (`flags` bitmask + `FillOrder = 2` reversal). |
| **TIFF Deflate** (`1024×1024` RGB, `26.4 KB → 3.15 MB`) |           3.13 _(DS)_ |       **2.94** |  **1.06×** | Reuses `vellum_rs_inflate_zlib` / `inflate_raw` synchronously before `DS`. |

## Phase 45 — Image Resampling, DICOM RLE, PDF GC Bucketing & DXF Full Parser (`#1409`–`#1413`)

Measured on `2026-12-26` (Node.js, warm medians, real `vellum_core.wasm` **`986.8 KB`** / `1,010,482 bytes`, `+67.6 KB` over Phase 44 `919.2 KB`, still `< 1 MiB`; all parity assertions passed):

| Workload                                                       | TS Baseline (ms) | Rust WASM (ms) |   Speedup | Notes                                                                                      |
| -------------------------------------------------------------- | ---------------: | -------------: | --------: | ------------------------------------------------------------------------------------------ |
| **Image `bilinearDownsample`** (`2048×2048` RGB → `1024×1024`) |             8.07 |       **7.88** | **1.02×** | Exact byte parity (`12.6 MB` input copy dominates total time).                             |
| **PNG `unfilterPngRows`** (`2048×2048` RGB Paeth)              |            72.67 |      **27.55** | **2.64×** | Exact byte parity (`vellum_rs_unfilter_png_rows`).                                         |
| **DICOM RLE 16-bit mono** (`1024×1024`)                        |             3.25 |       **1.76** | **1.84×** | Exact byte parity, MSB/LSB LE packing (`vellum_rs_decode_dicom_rle_frame`).                |
| **DICOM RLE 8-bit RGB** (`1024×1024`)                          |            11.11 |       **3.57** | **3.11×** | Exact byte parity, 3-plane PackBits decode → interleaved RGB.                              |
| **PDF GC/Dedup unique-len** (`4.31 MB`, 10 orphan, 9 dup)      |             3.50 |           5.65 |     0.62× | Length bucketing cut WASM from `~15.9 ms` → **`5.65 ms`** (copy + TS parse remain).        |
| **PDF GC/Dedup same-len** (`4.40 MB`, 10 orphan, 9 dup)        |            12.96 |          14.80 |     0.88× | Improved from Phase 44 `0.84×` with fast first-byte `find_bytes`.                          |
| **DXF Full Parser** (`100.9 KB`, `3,700` entities)             |             2.48 |           3.96 |     0.63× | `BLOCKS`/`INSERT`/`ELLIPSE`/`SPLINE`/`HATCH` exact parity (`3,700`); JSON bridge overhead. |

## Phase 44 — Core Byte/Pixel/Inflate/Crypto/GC Rust WASM Micro-Benchmarks (`#1302`–`#1307`)

Measured on `2026-12-26` (Node.js, warm medians, real `vellum_core.wasm` **`919.2 KB`** / `941,277 bytes`, `+23 KB` over Phase 43 `896 KB`; all parity assertions passed):

| Workload                                       | TS / JSON Baseline (ms) | Rust WASM (ms) |    Speedup | Notes                                                                                        |
| ---------------------------------------------- | ----------------------: | -------------: | ---------: | -------------------------------------------------------------------------------------------- |
| **RGBA Diff Heatmap** (`1920×1080`, `8.29 MB`) |                    8.14 |       **4.68** |  **1.74×** | Raw byte buffer FFI (`vellum_rs_diff_rgba_heatmap`), `82,944` changed pixels exact match.    |
| **TIFF Decode** (`1024×1024`, `3.15 MB`)       |          55.39 _(JSON)_ |       **1.19** | **46.35×** | Raw RGBA buffer FFI (`vellum_rs_decode_tiff_page_rgba`) eliminates JSON number arrays.       |
| **Inflate** (`1.10 MB` out, `3.2 KB` zlib)     |                    1.60 |       **0.73** |  **2.20×** | `vellum_rs_inflate_zlib` (`0.73 ms`) / `vellum_rs_inflate_raw` (`0.74 ms`).                  |
| **AES-256-CBC Encrypt** (`2.00 MB`, PKCS#7)    |                  109.12 |       **9.89** | **11.03×** | `vellum_rs_encrypt_aes_cbc` with stack `iv` & JS heap zeroize before `_free`.                |
| **PDF GC/Dedup** (`4.40 MB`, 10 orphan, 9 dup) |                   13.40 |          15.92 |      0.84× | Offloads SHA-256 hashing & BFS reachability to Rust; JS copy + unbucketed hash adds ~2.5 ms. |

## Phase 39 — Rust WASM Binary Crypto, Diff & TIFF/DICOM/DXF Decoders (`#851`–`#855`)

| Component                   | Module                                   | Key Behavior / Budget                                                                                                              |
| --------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **PDF RC4/AES-CBC Crypto**  | `crates/vellum-core/src/pdf_crypto.rs`   | Pure-Rust RC4-128 & FIPS-197 AES-128/256-CBC (PKCS#7, IV prepended), `MAX_CRYPTO_INPUT_BYTES = 128 MiB`.                           |
| **RGBA & Linear Text Diff** | `crates/vellum-core/src/binary_diff.rs`  | Overflow-checked RGBA heatmap (`MAX_DIFF_PIXELS = 32M`) + Hirschberg linear-space LCS text diff (`MAX_DIFF_TOKENS = 20,000`).      |
| **TIFF & DICOM LUT16**      | `crates/vellum-core/src/tiff_dicom.rs`   | Lazy single-page TIFF IFD decoder (Uncompressed/PackBits, cycle guard `1024`) + 65,536-entry DICOM 16-bit Window/Level LUT → RGBA. |
| **Streaming DXF & Bridge**  | `dxf_stream.rs`, `binary-wasm-bridge.ts` | Single-pass DXF parser (`MAX_DXF_ENTITIES = 200k`) + Worker bridge (`32 KiB` threshold, `checkedMalloc`, automatic TS fallback).   |

## Phase 38 — Rust WASM Streaming OOXML (`XLSX`/`DOCX`/`PPTX`) Parser (`#846`–`#850`)

| Component                    | Module                                           | Key Behavior / Budget                                                                                                                    |
| ---------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Streaming XML Tokenizer**  | `crates/vellum-core/src/xml_stream.rs`           | Zero-DOM byte-slice tokenizer with `MAX_XML_DEPTH = 128`, `MAX_XML_ENTITY_EXPANSIONS = 100_000`, `MAX_XML_INPUT_BYTES = 128 MiB`.        |
| **XLSX Streaming Parser**    | `crates/vellum-core/src/xlsx_stream.rs`          | Streams `sharedStrings.xml` (skips `<rPh>`) & worksheets with auto row/col indexing, merges, formulas, `XLSX_MAX_TOTAL_CELLS = 200_000`. |
| **DOCX/PPTX Stream Parsers** | `crates/vellum-core/src/{ooxml,pptx}_stream.rs`  | Streams DOCX paragraphs/styles/tables/image refs and PPTX text boxes/tables/images with EMU→pt layout coordinates.                       |
| **Office Worker Bridge**     | `packages/core/src/worker/office-wasm-bridge.ts` | Routes XML `>= 64 KiB` to `vellum_core.wasm` via `checkedMalloc` with automatic safe fallback to existing TS parsers on null/OOM/error.  |

## Phase 23 — Clip-Based Tile Rendering, `FX_FILEAVAIL` Streaming & Tools Hub (`#258`)

| Capability                         | Module                                           | Key Ceiling / Behavior                                                                                                                           |
| ---------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Clip-Based Tile Rendering**      | `packages/core/src/worker/pdfium-tile.ts`        | Allocates only `tileWidth × tileHeight × 4` BGRA bytes (`512px` tiles at `scale >= 2.5`), shifting PDFium origin by `(-tileX, -tileY)`.          |
| **Adapter Tile LRU Integration**   | `packages/core/src/adapters/pdf-wasm-adapter.ts` | `TileLruCache(64)` with automatic invalidation on page mutations, redactions, and `dispose()`.                                                   |
| **Progressive Linearized Loader**  | `packages/core/src/progressive-pdf-loader.ts`    | Coalesced `ByteRangeSegment` tracking over `RangeChunkReader` with `/Linearized` header detection, `onFirstChunkReady`, and HTTP `200` fallback. |
| **PDFium `FX_FILEAVAIL` Bindings** | `packages/core/src/worker/pdfium-avail.ts`       | Binds exported PDFium 162 `_FPDFAvail_*` C ABI callbacks (`IsDataAvail`, `m_GetBlock`, `AddSegment`) for async HTTP `206` hint queuing.          |

## Phase 19 — High-Zoom Tile, Worker Pool & Range Streaming Architecture (`#123`)

| Capability                     | Module                                           | Key Ceiling / Behavior                                                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **High-Zoom Tile Rendering**   | `packages/core/src/tile-scheduler.ts`            | Activates at `scale >= 2.5`; `512px` tiles with configurable `overscan` and bounded `TileLruCache` (`maxTiles = 64` default, evicts oldest with `onEvict` cleanup).                                       |
| **Multi-Worker Pool**          | `packages/core/src/worker/worker-pool.ts`        | Priority queue (`high` > `normal` > `low`), `AbortSignal` & tag-based `cancelPending()`, bounded default pool (`clamp(hardwareConcurrency - 1, 1, 4)`), safe single-worker fallback.                      |
| **HTTP Range Chunk Streaming** | `packages/core/src/range-chunk-reader.ts`        | `HEAD` probe + `/Linearized` header detection + sparse HTTP `206` chunk LRU (`256 KiB`, `maxCachedChunks = 32`), concurrent read deduplication, automatic full-GET fallback on `200`/unsupported servers. |
| **Multi-Tab & Split View**     | `packages/ui/src/components/vellum-workspace.ts` | `<vellum-workspace>` renders 2 independent `<vellum-viewer>` panes side-by-side (`1fr 1fr`) with separate viewport, zoom, and page state.                                                                 |

> `performance.memory` is Chromium-only (`n/a` on WebKit).

## Scenarios

1. **500-page text PDF (`0.14 MB`)**:
   - Generated in memory with Helvetica text (`Vellum Perf Page <N> token-<N>`).
   - Measures initial load to Page 1 canvas rendered (`TTFP`), jump-render latency across pages `125 → 250 → 375 → 500`, active canvas count (`<= 14` LRU cap), plain search (`"Page 500"`), Rust regex search (`"token-500"`), and JS heap size.
2. **20.6 MB high-resolution image PDF (`6 pages × 1200×1000 uncompressed RGB`)**:
   - Compares local file input loading (`#file-picker` via Playwright `setInputFiles`) against a local HTTP server supporting `HEAD` + HTTP `206` Range chunks (`512 KiB` default chunk size).

## Raw JSON Snapshot

```json
{
  "generatedAt": "2026-12-24T09:37:35.453Z",
  "results": [
    {
      "browser": "chromium",
      "pdf500": {
        "sizeMb": 0.14,
        "ttfpMs": 140,
        "jumpAvgMs": 1317,
        "jumpP95Ms": 1318,
        "activeCanvases": 14,
        "plainMs": 6,
        "plainHits": 1,
        "regexMs": 4,
        "regexHits": 1,
        "heapMb": 20.69
      },
      "highRes": {
        "sizeMb": 20.6,
        "localTtfpMs": 1013,
        "rangeTtfpMs": 99,
        "heapLocalMb": 414.85,
        "heapRangeMb": 51.02
      }
    },
    {
      "browser": "webkit",
      "pdf500": {
        "sizeMb": 0.14,
        "ttfpMs": 177,
        "jumpAvgMs": 258,
        "jumpP95Ms": 268,
        "activeCanvases": 14,
        "plainMs": 7,
        "plainHits": 1,
        "regexMs": 8,
        "regexHits": 1,
        "heapMb": null
      },
      "highRes": {
        "sizeMb": 20.6,
        "localTtfpMs": 592,
        "rangeTtfpMs": 129,
        "heapLocalMb": null,
        "heapRangeMb": null
      }
    }
  ]
}
```

## Bottleneck Analysis & Follow-up Opportunities

1. **Chromium far-page jump latency (`1317 ms` vs WebKit `258 ms`)**:
   - Initial TTFP (`140 ms`) and search (`4–6 ms`) are very fast, while jumping across 125-page increments triggers ~1.3s latency in Chromium. Candidate optimization: cancel stale off-screen render requests on jump, profile `IntersectionObserver` / scroll settle timing, and consider priority queue ordering in the Worker client.
2. **Large local `File` upload heap spike (`414.85 MB` vs HTTP Range `51.02 MB`)**:
   - HTTP `206` Range loading delivered `99 ms` TTFP and **8× lower JS heap** (`51.02 MB`) vs `setInputFiles` (`1013 ms` / `414.85 MB`, which also includes Playwright's CDP buffer serialization overhead). Follow-up: profile real user `<input type="file">` streaming via `File.slice()` and `FPDF_LoadCustomDocument`.
3. **LRU canvas cap verified at scale**:
   - Both Chromium and WebKit stayed strictly at `14` active canvases across 500 pages, confirming bounded GPU/backing-store memory.
4. **Safari/WebKit dev-server COEP caching quirk**:
   - Re-navigating to the same Vite `?worker_file&type=module` URL in the same WebKit context triggered `Worker load was blocked by Cross-Origin-Embedder-Policy`. Using a fresh browser context per run resolves it in automation; production builds bundle the worker without Vite's `?worker_file` query path.
5. **Local Firefox limitation**:
   - `firefox-1589` fails to launch on macOS in this environment (`Could not find profile folder.`). Firefox numbers should be captured on Linux CI when scheduled.
