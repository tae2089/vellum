# Vellum Performance Benchmarks

Baseline measurements collected via `pnpm bench:pdf` ([`scripts/run-perf-benchmark.mjs`](../scripts/run-perf-benchmark.mjs)) on `2026-12-24` (macOS, local Vite dev server with COOP/COEP headers, Playwright `chromium` and `webkit`).

## Baseline Summary

| Browser      | 500p TTFP (ms) | Jump Avg / P95 (ms) | LRU Canvases | Plain / Regex Search (ms) | 500p Heap (MB) | 20.6 MB Local / Range TTFP (ms) |
| ------------ | -------------: | ------------------: | -----------: | ------------------------: | -------------: | ------------------------------: |
| **chromium** |            140 |         1317 / 1318 |           14 |                     6 / 4 |          20.69 |                       1013 / 99 |
| **webkit**   |            177 |           258 / 268 |           14 |                     7 / 8 |            n/a |                       592 / 129 |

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
