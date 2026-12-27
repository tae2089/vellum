#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DUAL_WASM_FILES = [
  "pdfium.js",
  "pdfium.mjs",
  "pdfium.wasm",
  "vellum_core.mjs",
  "vellum_core.wasm",
];

export const OPTIONAL_HWP_FILES = ["rhwp.js", "rhwp_bg.wasm"];

export const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export function normalizeBasePath(basePath) {
  const raw = String(basePath ?? "/").trim() || "/";
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

export function assertNoSymlinks(dirPath) {
  const entries = readdirSync(dirPath);
  for (const entry of entries) {
    const full = path.join(dirPath, entry);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Unexpected symlink in self-host directory: ${full}`);
    }
    if (stat.isDirectory()) {
      assertNoSymlinks(full);
    }
  }
}

export function copySelfHostAssets({ sourceWasmDir, targetAssetsDir, includeHwp = true }) {
  const targetWasmDir = path.join(targetAssetsDir, "wasm");
  mkdirSync(targetWasmDir, { recursive: true });
  const copied = [];
  for (const file of DUAL_WASM_FILES) {
    const src = path.join(sourceWasmDir, file);
    if (!existsSync(src)) throw new Error(`Missing required dual-WASM asset: ${src}`);
    copyFileSync(src, path.join(targetWasmDir, file));
    copied.push(`wasm/${file}`);
  }
  if (includeHwp) {
    for (const file of OPTIONAL_HWP_FILES) {
      const src = path.join(sourceWasmDir, file);
      if (!existsSync(src)) continue;
      copyFileSync(src, path.join(targetWasmDir, file));
      copied.push(`wasm/${file}`);
    }
  }
  assertNoSymlinks(targetAssetsDir);
  return copied;
}

export function assertRequestsUnderBasePath(requestUrls, origin, basePath) {
  const normalized = normalizeBasePath(basePath);
  const violations = [];
  for (const rawUrl of requestUrls) {
    if (rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) continue;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      violations.push(rawUrl);
      continue;
    }
    if (parsed.origin !== origin) violations.push(`${rawUrl} (unexpected origin)`);
    else if (!parsed.pathname.startsWith(normalized)) {
      violations.push(`${rawUrl} (outside ${normalized})`);
    }
  }
  return { ok: violations.length === 0, violations };
}

function resolveMountFile(mounts, pathname) {
  for (const mount of mounts) {
    const prefix = normalizeBasePath(mount.basePath);
    if (pathname === prefix.slice(0, -1)) {
      return { redirect: prefix };
    }
    if (!pathname.startsWith(prefix)) continue;
    const rel = pathname.slice(prefix.length) || "index.html";
    const resolved = path.resolve(mount.dir, rel);
    if (!resolved.startsWith(path.resolve(mount.dir) + path.sep) && resolved !== mount.dir) {
      return { status: 403 };
    }
    if (existsSync(resolved) && statSync(resolved).isFile()) {
      return { filePath: resolved };
    }
    return { status: 404 };
  }
  return { status: 404 };
}

export function startSelfHostServer(mounts) {
  const server = http.createServer((req, res) => {
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) {
      res.setHeader(name, value);
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const target = resolveMountFile(mounts, decodeURIComponent(url.pathname));
    if (target.redirect) {
      res.setHeader("Location", target.redirect);
      res.writeHead(301);
      res.end();
      return;
    }
    if (!target.filePath) {
      res.writeHead(target.status ?? 404);
      res.end("Not Found");
      return;
    }
    const body = readFileSync(target.filePath);
    const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
    res.setHeader("ETag", etag);
    const ext = path.extname(target.filePath);
    res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
    res.writeHead(200);
    res.end(body);
  });

  return new Promise((resolveStart, rejectStart) => {
    server.once("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolveStart({
        origin: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function buildStaticSite({ appRoot, basePath, outDir, sourceWasmDir, includeHwp }) {
  const { build } = await import("vite");
  const normalized = normalizeBasePath(basePath);
  mkdirSync(outDir, { recursive: true });
  await build({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    base: normalized,
    logLevel: "silent",
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: true,
    },
  });
  const copied = copySelfHostAssets({
    sourceWasmDir,
    targetAssetsDir: path.join(outDir, "vellum-assets"),
    includeHwp,
  });
  assertNoSymlinks(outDir);
  return { basePath: normalized, outDir, copied };
}

async function verifyMountedBase({ browser, origin, basePath, fixturePdf }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests = [];
  const pageErrors = [];
  const failedResponses = [];
  const workerRequests = [];
  const missingIsolation = [];

  page.on("request", (req) => {
    const url = req.url();
    requests.push(url);
    // WebKit reports module worker requests as "other" instead of "script".
    if (/\/assets\/.*worker.*\.js$/i.test(new URL(url).pathname)) workerRequests.push(url);
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("response", (res) => {
    if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`);
    const headers = res.headers();
    const url = res.url();
    if (
      url.startsWith(origin) &&
      (headers["cross-origin-opener-policy"] !== "same-origin" ||
        headers["cross-origin-embedder-policy"] !== "require-corp")
    ) {
      missingIsolation.push(`${res.status()} ${url}`);
    }
  });

  try {
    await page.goto(`${origin}${basePath}`, { waitUntil: "domcontentloaded" });
    const crossOriginIsolated = await page.evaluate(() => self.crossOriginIsolated);
    const viewer = page.locator("vellum-viewer");
    await viewer.waitFor({ state: "visible", timeout: 15_000 });
    await viewer.locator("#file-picker").setInputFiles(fixturePdf);
    await viewer
      .locator('.page-slot[data-page="0"] .text-layer')
      .filter({ hasText: "Vellum 한글" })
      .waitFor({ timeout: 15_000 });
    await viewer.locator(".badge.ok").filter({ hasText: "SAB: ON" }).waitFor({ timeout: 10_000 });
    const canvasSize = await viewer
      .locator('.page-slot[data-page="0"] canvas')
      .evaluate((el) => ({ width: el.width, height: el.height }));

    await viewer.locator('button[data-action="toggle-search"]').click();
    await viewer.locator(".search-input").fill("Vellum");
    await viewer
      .locator(".search-bar")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    await viewer.locator(".search-count").filter({ hasText: "1 / 1" }).waitFor({ timeout: 10_000 });

    const containment = assertRequestsUnderBasePath(requests, origin, basePath);
    return {
      basePath,
      ok:
        crossOriginIsolated &&
        canvasSize.width > 0 &&
        canvasSize.height > 0 &&
        workerRequests.length > 0 &&
        containment.ok &&
        pageErrors.length === 0 &&
        failedResponses.length === 0 &&
        missingIsolation.length === 0,
      crossOriginIsolated,
      canvasSize,
      requestCount: requests.length,
      workerRequests: workerRequests.length,
      violations: containment.violations,
      pageErrors,
      failedResponses,
      missingIsolation,
    };
  } finally {
    await context.close();
  }
}

function parseCliArgs(argv) {
  const opts = { browser: "chromium", includeHwp: true, json: false };
  for (const arg of argv) {
    if (arg.startsWith("--browser=")) opts.browser = arg.slice("--browser=".length);
    else if (arg === "--no-hwp") opts.includeHwp = false;
    else if (arg === "--json") opts.json = true;
  }
  return opts;
}

export async function verifySelfHostSubpath(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const sourceWasmDir = path.join(rootDir, "packages/core/assets/wasm");
  const appRoot = path.join(rootDir, "apps/demo-react");
  const fixturePdf = path.join(rootDir, "tests/fixtures/korean-sample.pdf");
  const browserName = options.browser ?? "chromium";
  const includeHwp = options.includeHwp !== false;
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "vellum-selfhost-"));
  let server = null;
  let browser = null;
  const cleanup = async () => {
    if (browser) await browser.close().catch(() => undefined);
    browser = null;
    if (server) await server.close().catch(() => undefined);
    server = null;
    rmSync(tempRoot, { recursive: true, force: true });
  };
  const onSignal = () => void cleanup().finally(() => process.exit(130));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const buildOpts = { appRoot, sourceWasmDir, includeHwp };
    const rootSite = await buildStaticSite({
      ...buildOpts,
      basePath: "/",
      outDir: path.join(tempRoot, "root"),
    });
    const subpathSite = await buildStaticSite({
      ...buildOpts,
      basePath: "/vellum/",
      outDir: path.join(tempRoot, "subpath"),
    });
    // Order specific subpath before root so /vellum/ resolves to the subpath bundle.
    server = await startSelfHostServer([
      { basePath: "/vellum/", dir: subpathSite.outDir },
      { basePath: "/", dir: rootSite.outDir },
    ]);
    const pw = await import("@playwright/test");
    browser = await pw[browserName].launch();
    const results = [
      await verifyMountedBase({ browser, origin: server.origin, basePath: "/", fixturePdf }),
      await verifyMountedBase({ browser, origin: server.origin, basePath: "/vellum/", fixturePdf }),
    ];
    return {
      ok: results.every((r) => r.ok),
      browser: browserName,
      symlinksChecked: true,
      assetsCopied: rootSite.copied,
      results,
    };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await cleanup();
  }
}

function printSelfHostResult(result) {
  const status = result.ok ? "PASS" : "FAIL";
  console.log(
    `[selfhost] ${status} base=${result.basePath} coi=${result.crossOriginIsolated} requests=${result.requestCount} workers=${result.workerRequests} violations=${result.violations.length}`,
  );
  for (const key of ["violations", "pageErrors", "failedResponses", "missingIsolation"]) {
    if (result[key].length) console.error(`  ${key}:`, result[key]);
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const report = await verifySelfHostSubpath(opts);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const r of report.results) printSelfHostResult(r);
  }
  process.exit(report.ok ? 0 : 1);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((error) => {
    process.stderr.write(
      `[selfhost] FAILED: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
