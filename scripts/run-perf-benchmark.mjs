import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import http from "node:http";
import { performance } from "node:perf_hooks";
import { chromium, webkit } from "@playwright/test";

const VITE_PORT = 5173;
const VITE_URL = `http://localhost:${VITE_PORT}`;

function buildTextPdf(pageCount) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds = [];

  for (let i = 1; i <= pageCount; i++) {
    const stream = `BT /F1 16 Tf 56 720 Td (Vellum Perf Page ${i} token-${i}) Tj ET`;
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;

  const chunks = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let cursor = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const buf = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, "ascii");
    chunks.push(buf);
    cursor += buf.length;
  }
  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

function buildHighResImagePdf(pageCount = 6, width = 1200, height = 1000) {
  const rawImage = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 3;
    const base = (y * 255) / height;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x * 3;
      rawImage[idx] = (base + x) & 255;
      rawImage[idx + 1] = (y ^ x) & 255;
      rawImage[idx + 2] = 200;
    }
  }
  const objects = [];
  const addObj = (bufs) => {
    objects.push(bufs);
    return objects.length;
  };
  const catalogId = addObj([Buffer.alloc(0)]);
  const pagesId = addObj([Buffer.alloc(0)]);
  const pageIds = [];

  for (let i = 0; i < pageCount; i++) {
    const imgHeader = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rawImage.length} >>\nstream\n`,
      "ascii",
    );
    const imgId = addObj([imgHeader, rawImage, Buffer.from("\nendstream", "ascii")]);
    const content = `q 500 0 0 416 56 320 cm /Im0 Do Q`;
    const contentId = addObj([
      Buffer.from(
        `<< /Length ${Buffer.byteLength(content, "ascii")} >>\nstream\n${content}\nendstream`,
        "ascii",
      ),
    ]);
    const pageId = addObj([
      Buffer.from(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
        "ascii",
      ),
    ]);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = [Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, "ascii")];
  objects[pagesId - 1] = [
    Buffer.from(
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`,
      "ascii",
    ),
  ];

  const chunks = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let cursor = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const head = Buffer.from(`${i + 1} 0 obj\n`, "ascii");
    const tail = Buffer.from("\nendobj\n", "ascii");
    chunks.push(head, ...objects[i], tail);
    cursor += head.length + tail.length + objects[i].reduce((sum, b) => sum + b.length, 0);
  }
  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

function startRangeServer(pdfBuffer) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const commonHeaders = {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "accept-ranges": "bytes",
        "content-type": "application/pdf",
      };
      if (req.method === "OPTIONS") {
        res.writeHead(204, commonHeaders);
        res.end();
        return;
      }
      if (req.method === "HEAD") {
        res.writeHead(200, { ...commonHeaders, "content-length": String(pdfBuffer.length) });
        res.end();
        return;
      }
      const range = req.headers.range;
      if (range?.startsWith("bytes=")) {
        const [rawStart, rawEnd] = range.slice(6).split("-");
        const start = Number.parseInt(rawStart, 10) || 0;
        const end = rawEnd
          ? Math.min(pdfBuffer.length - 1, Number.parseInt(rawEnd, 10))
          : pdfBuffer.length - 1;
        res.writeHead(206, {
          ...commonHeaders,
          "content-range": `bytes ${start}-${end}/${pdfBuffer.length}`,
          "content-length": String(end - start + 1),
        });
        res.end(pdfBuffer.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { ...commonHeaders, "content-length": String(pdfBuffer.length) });
      res.end(pdfBuffer);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/highres.pdf` });
    });
  });
}

async function waitForServer(url, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function ensureViteServer() {
  try {
    const res = await fetch(VITE_URL);
    if (res.ok) return null;
  } catch {
    // spawn below
  }
  const child = spawn("pnpm", ["dev:react", "--port", String(VITE_PORT), "--strictPort"], {
    stdio: "ignore",
    detached: false,
  });
  await waitForServer(VITE_URL);
  return child;
}

function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

async function readHeapMb(page) {
  return page.evaluate(() => {
    const mem = performance.memory;
    return mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null;
  });
}

async function waitForCanvasRendered(page, pageIndex, timeout = 30_000) {
  await page.waitForFunction(
    (idx) => {
      const viewer = document.querySelector("vellum-viewer");
      const canvas = viewer?.shadowRoot?.querySelector(`.page-slot[data-page="${idx}"] canvas`);
      return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
    },
    pageIndex,
    { timeout },
  );
}

async function openFreshPage(browser, name) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (err) => console.error(`[${name}:pageerror]`, err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(`[${name}:console.error]`, msg.text());
  });
  await page.goto(VITE_URL);
  await page.waitForSelector("vellum-viewer");
  return { context, page };
}

async function benchBrowser(name, launcher, pdf500, highResPdf, highResUrl) {
  const browser = await launcher.launch();
  const s1 = await openFreshPage(browser, name);
  const page = s1.page;

  const ttfp500Start = performance.now();
  await page.locator("vellum-viewer #file-picker").setInputFiles({
    name: "perf-500p.pdf",
    mimeType: "application/pdf",
    buffer: pdf500,
  });
  await waitForCanvasRendered(page, 0);
  const ttfp500Ms = Math.round(performance.now() - ttfp500Start);

  const jumpMs = [];
  for (const target of [125, 250, 375, 500]) {
    const t0 = performance.now();
    await page.evaluate((p) => {
      document.querySelector("vellum-viewer").goToPage(p);
    }, target);
    await waitForCanvasRendered(page, target - 1);
    jumpMs.push(Math.round(performance.now() - t0));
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

  const searchStats = await page.evaluate(async () => {
    const engine = document.querySelector("vellum-viewer").getEngine();
    const t0 = performance.now();
    const plain = await engine.search("Page 500");
    const plainMs = Math.round(performance.now() - t0);
    const t1 = performance.now();
    const regex = await engine.search("token-500", { regex: true });
    const regexMs = Math.round(performance.now() - t1);
    return { plainMs, plainHits: plain.matches.length, regexMs, regexHits: regex.matches.length };
  });
  const heap500Mb = await readHeapMb(page);
  await s1.context.close();

  const s2 = await openFreshPage(browser, name);
  console.error(`[${name}] starting 22MB local load...`);
  const localStart = performance.now();
  await s2.page.locator("vellum-viewer #file-picker").setInputFiles({
    name: "highres-22mb.pdf",
    mimeType: "application/pdf",
    buffer: highResPdf,
  });
  await waitForCanvasRendered(s2.page, 0, 45_000);
  const highResLocalMs = Math.round(performance.now() - localStart);
  const heapHighResLocalMb = await readHeapMb(s2.page);
  await s2.context.close();

  const s3 = await openFreshPage(browser, name);
  console.error(`[${name}] starting 22MB HTTP 206 range load...`);
  const rangeStart = performance.now();
  await s3.page.evaluate(async (url) => {
    await document.querySelector("vellum-viewer").loadDocument(url);
  }, highResUrl);
  await waitForCanvasRendered(s3.page, 0, 45_000);
  const highResRangeMs = Math.round(performance.now() - rangeStart);
  const heapHighResRangeMb = await readHeapMb(s3.page);
  await s3.context.close();

  await browser.close();
  return {
    browser: name,
    pdf500: {
      sizeMb: Number((pdf500.length / (1024 * 1024)).toFixed(2)),
      ttfpMs: ttfp500Ms,
      jumpAvgMs: Math.round(jumpMs.reduce((a, b) => a + b, 0) / jumpMs.length),
      jumpP95Ms: p95(jumpMs),
      activeCanvases,
      ...searchStats,
      heapMb: heap500Mb,
    },
    highRes: {
      sizeMb: Number((highResPdf.length / (1024 * 1024)).toFixed(2)),
      localTtfpMs: highResLocalMs,
      rangeTtfpMs: highResRangeMs,
      heapLocalMb: heapHighResLocalMb,
      heapRangeMb: heapHighResRangeMb,
    },
  };
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  const pdf500 = buildTextPdf(500);
  const highResPdf = buildHighResImagePdf(6, 1200, 1000);
  console.error(
    `[bench] pdf500=${(pdf500.length / 1048576).toFixed(2)}MB, highRes=${(highResPdf.length / 1048576).toFixed(2)}MB`,
  );
  const { server: rangeServer, url: highResUrl } = await startRangeServer(highResPdf);
  const viteProc = await ensureViteServer();

  try {
    const results = [];
    for (const [name, launcher] of [
      ["chromium", chromium],
      ["webkit", webkit],
    ]) {
      results.push(await benchBrowser(name, launcher, pdf500, highResPdf, highResUrl));
    }
    const report = { generatedAt: new Date().toISOString(), results };
    const json = JSON.stringify(report, null, 2);
    if (outPath) writeFileSync(outPath, `${json}\n`, "utf8");
    console.log(json);
    console.log(
      "\n| Browser | 500p TTFP (ms) | Jump Avg / P95 (ms) | LRU Canvases | Plain / Regex Search (ms) | 500p Heap (MB) | 22MB Local / Range TTFP (ms) |",
    );
    console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of results) {
      console.log(
        `| ${r.browser} | ${r.pdf500.ttfpMs} | ${r.pdf500.jumpAvgMs} / ${r.pdf500.jumpP95Ms} | ${r.pdf500.activeCanvases} | ${r.pdf500.plainMs} / ${r.pdf500.regexMs} | ${r.pdf500.heapMb ?? "n/a"} | ${r.highRes.localTtfpMs} / ${r.highRes.rangeTtfpMs} |`,
      );
    }
  } finally {
    rangeServer.close();
    viteProc?.kill("SIGTERM");
  }
}

await main();
