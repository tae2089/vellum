import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium, firefox, webkit } from "@playwright/test";
import {
  buildHighResImagePdf,
  buildTextPdf,
  reportRangeTiming,
  startRangeServer,
} from "./perf-bench-fixtures.mjs";
import { summarizePageJumps } from "./perf-bench-samples.mjs";
import { checkBenchmarkSearch } from "./perf-bench-search.mjs";
import { startBenchmarkDemo } from "./perf-bench-server.mjs";

const PDF_BENCH_PAGE_COUNT = 500;

async function readHeapMb(page) {
  return page.evaluate(() => {
    const mem = performance.memory;
    return mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null;
  });
}

function hasPageCanvas(pageIndex) {
  const viewer = document.querySelector("vellum-viewer");
  const canvas = viewer?.shadowRoot?.querySelector(`.page-slot[data-page="${pageIndex}"] canvas`);
  return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
}

async function waitForCanvasRendered(page, pageIndex, timeout = 30_000) {
  await page.waitForFunction(hasPageCanvas, pageIndex, { timeout });
}

async function openFreshPage(browser, name, demoUrl) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (err) => console.error(`[${name}:pageerror]`, err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(`[${name}:console.error]`, msg.text());
  });
  await page.goto(demoUrl);
  await page.waitForSelector("vellum-viewer");
  return { context, page };
}

async function measureWorkerOps(page) {
  return page.evaluate(async () => {
    const engine = document.querySelector("vellum-viewer").getEngine();
    const timed = async (fn) => {
      const t0 = performance.now();
      await fn();
      return Math.round(performance.now() - t0);
    };
    const saveMs = await timed(() => engine.saveDocument());
    const verifySignaturesMs = await timed(() => engine.verifySignatures());
    const validateComplianceMs = await timed(() => engine.validateCompliance());
    const optimizeMs = await timed(() => engine.optimizeDocument());
    const convertPdfAMs = await timed(() => engine.convertToPdfA2b({ language: "ko-KR" }));
    return { saveMs, verifySignaturesMs, validateComplianceMs, optimizeMs, convertPdfAMs };
  });
}

async function benchBrowser(
  name,
  launcher,
  pdf500Path,
  pdf500Len,
  highResPath,
  highResLen,
  range,
  demoUrl,
) {
  let browser;
  try {
    browser = await launcher.launch();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[${name}] unavailable: ${msg}`);
    return { browser: name, unavailable: msg };
  }
  const s1 = await openFreshPage(browser, name, demoUrl);
  const page = s1.page;

  const ttfp500Start = performance.now();
  await page.locator("vellum-viewer #file-picker").setInputFiles(pdf500Path);
  await waitForCanvasRendered(page, 0);
  const ttfp500Ms = Math.round(performance.now() - ttfp500Start);

  const jumpSamples = [];
  for (const target of [125, 250, 375, 500]) {
    const canvasReadyBeforeJump = await page.evaluate(hasPageCanvas, target - 1);
    const t0 = performance.now();
    await page.evaluate((p) => {
      document.querySelector("vellum-viewer").goToPage(p);
    }, target);
    await waitForCanvasRendered(page, target - 1);
    jumpSamples.push({
      page: target,
      elapsedMs: Math.round(performance.now() - t0),
      canvasReadyBeforeJump,
    });
  }

  const activeCanvases = await page.evaluate(() => {
    const canvases =
      document.querySelector("vellum-viewer")?.shadowRoot?.querySelectorAll(".page-slot canvas") ??
      [];
    let count = 0;
    for (const c of canvases) {
      if (c.width > 0 && c.height > 0) count++;
    }
    return count;
  });

  const { plainPages, regexPages, plainMs, regexMs } = await page.evaluate(async (lastPage) => {
    const engine = document.querySelector("vellum-viewer").getEngine();
    const t0 = performance.now();
    const plain = await engine.search(`Page ${lastPage}`);
    const plainMs = Math.round(performance.now() - t0);
    const t1 = performance.now();
    const regex = await engine.search(`token-${lastPage}`, { regex: true });
    const regexMs = Math.round(performance.now() - t1);
    return {
      plainMs,
      plainPages: plain.matches.map(({ pageIndex }) => pageIndex),
      regexMs,
      regexPages: regex.matches.map(({ pageIndex }) => pageIndex),
    };
  }, PDF_BENCH_PAGE_COUNT);
  const searchVerification = {
    plain: checkBenchmarkSearch(PDF_BENCH_PAGE_COUNT - 1, plainPages),
    regex: checkBenchmarkSearch(PDF_BENCH_PAGE_COUNT - 1, regexPages),
  };
  if (!searchVerification.plain.valid || !searchVerification.regex.valid) {
    await browser.close();
    return { browser: name, invalidSearch: true, searchVerification };
  }
  const heap500Mb = await readHeapMb(page);
  await s1.context.close();

  const s2 = await openFreshPage(browser, name, demoUrl);
  console.error(`[${name}] starting 20.6MB local load via temp file path (no CDP buffer copy)...`);
  const localStart = performance.now();
  await s2.page.locator("vellum-viewer #file-picker").setInputFiles(highResPath);
  await waitForCanvasRendered(s2.page, 0, 45_000);
  const highResLocalMs = Math.round(performance.now() - localStart);
  const heapHighResLocalMb = await readHeapMb(s2.page);

  console.error(`[${name}] measuring 5 Worker ops on 20.6MB PDF...`);
  const workerOps = await measureWorkerOps(s2.page);
  await s2.context.close();

  const s3 = await openFreshPage(browser, name, demoUrl);
  console.error(`[${name}] starting high-resolution PDF URL load...`);
  const { url: highResUrl, takeTraffic } = range;
  takeTraffic();
  const rangeStart = performance.now();
  await s3.page.evaluate(async (url) => {
    await document.querySelector("vellum-viewer").loadDocument(url);
  }, highResUrl);
  await waitForCanvasRendered(s3.page, 0, 45_000);
  const highResRangeMs = Math.round(performance.now() - rangeStart);
  const heapHighResRangeMb = await readHeapMb(s3.page);
  await s3.context.close();
  const rangeTiming = reportRangeTiming(highResRangeMs, takeTraffic());

  await browser.close();
  return {
    browser: name,
    pdf500: {
      sizeMb: Number((pdf500Len / (1024 * 1024)).toFixed(2)),
      ttfpMs: ttfp500Ms,
      ...summarizePageJumps(jumpSamples),
      activeCanvases,
      plainMs,
      plainHits: plainPages.length,
      regexMs,
      regexHits: regexPages.length,
      searchVerification,
      heapMb: heap500Mb,
    },
    highRes: {
      sizeMb: Number((highResLen / (1024 * 1024)).toFixed(2)),
      localTtfpMs: highResLocalMs,
      ...rangeTiming,
      heapLocalMb: heapHighResLocalMb,
      heapRangeMb: rangeTiming.urlLoadMode === "range" ? heapHighResRangeMb : null,
      heapUrlMb: heapHighResRangeMb,
      workerOps,
    },
  };
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  const pdf500 = buildTextPdf(PDF_BENCH_PAGE_COUNT);
  const highResPdf = buildHighResImagePdf(6, 1200, 1000);
  const tmpDir = mkdtempSync(join(tmpdir(), "vellum-bench-"));
  const pdf500Path = join(tmpDir, "perf-500p.pdf");
  const highResPath = join(tmpDir, "highres-20mb.pdf");
  let rangeServer;
  let demo;
  try {
    writeFileSync(pdf500Path, pdf500);
    writeFileSync(highResPath, highResPdf);
    console.error(
      `[bench] pdf500=${(pdf500.length / 1048576).toFixed(2)}MB, highRes=${(highResPdf.length / 1048576).toFixed(2)}MB`,
    );
    demo = await startBenchmarkDemo();
    const range = await startRangeServer(highResPdf);
    rangeServer = range.server;
    const results = [];
    for (const [name, launcher] of [
      ["chromium", chromium],
      ["webkit", webkit],
      ["firefox", firefox],
    ]) {
      results.push(
        await benchBrowser(
          name,
          launcher,
          pdf500Path,
          pdf500.length,
          highResPath,
          highResPdf.length,
          range,
          demo.url,
        ),
      );
    }
    const report = { generatedAt: new Date().toISOString(), results };
    const json = JSON.stringify(report, null, 2);
    if (outPath) writeFileSync(outPath, `${json}\n`, "utf8");
    console.log(json);
    console.log(
      "\n| Browser | 500p TTFP (ms) | Jump Avg / Max (ms) | LRU | Plain / Regex (ms) | 500p / 20.6MB Heap (MB) | Local / Range TTFP (ms) | save / verify / compliance / opt / pdfa (ms) |",
    );
    console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of results) {
      if (r.invalidSearch) {
        console.log(`| ${r.browser} | invalid search result | - | - | - | - | - | - |`);
        continue;
      }
      if (r.unavailable) {
        console.log(
          `| ${r.browser} | unavailable (${r.unavailable.split("\n")[0]}) | - | - | - | - | - | - |`,
        );
        continue;
      }
      const w = r.highRes.workerOps;
      const rangeMetric =
        r.highRes.rangeTtfpMs ?? `n/a (${r.highRes.urlLoadMode}, URL ${r.highRes.urlTtfpMs} ms)`;
      console.log(
        `| ${r.browser} | ${r.pdf500.ttfpMs} | ${r.pdf500.jumpAvgMs} / ${r.pdf500.jumpMaxMs} | ${r.pdf500.activeCanvases} | ${r.pdf500.plainMs} / ${r.pdf500.regexMs} | ${r.pdf500.heapMb ?? "n/a"} / ${r.highRes.heapLocalMb ?? "n/a"} | ${r.highRes.localTtfpMs} / ${rangeMetric} | ${w.saveMs} / ${w.verifySignaturesMs} / ${w.validateComplianceMs} / ${w.optimizeMs} / ${w.convertPdfAMs} |`,
      );
    }
  } finally {
    rangeServer?.close();
    try {
      await demo?.close();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

await main();
