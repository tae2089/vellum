import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const idleMs = 500;
const samples = {
  docx: { file: "rich-korean-sample.docx", query: "2026-12-24" },
  xlsx: { file: "korean-sample.xlsx", query: "상세 검증 코드 2026-12" },
  pptx: { file: "korean-sample.pptx", query: "완료 2026-12" },
};

type Session = { initialized: boolean[]; parsed: string[]; terminations: number };

async function observeSessions(page: Page) {
  return page.evaluateHandle(async (fallbackUrl) => {
    // Keep Vite's exact URL, including a possible module version query string.
    const entry = performance
      .getEntriesByType("resource")
      .find((resource) => new URL(resource.name).pathname.endsWith("/packages/core/dist/index.js"));
    const api: typeof import("../../packages/core/src/index.js") = await import(
      entry?.name ?? fallbackUrl
    );
    const engines = Array.from(document.querySelectorAll("vellum-viewer"), (viewer) =>
      (viewer as VellumViewerElement).getEngine(),
    );
    const sameModule = engines.every((engine) => engine.constructor === api.VellumEngine);
    const sessions: Session[] = [];
    const byWorker = new WeakMap<Worker, Session>();
    function observeReply(worker: Worker, session: Session, id: number, kind: string) {
      const reply = ({ data }: MessageEvent) => {
        if (data?.id !== id) return;
        worker.removeEventListener("message", reply);
        const ok = data.ok === true && data.kind === kind;
        if (kind === "init-wasm") session.initialized.push(ok && data.loaded === true);
        else session.parsed.push(ok ? kind : "failed");
      };
      worker.addEventListener("message", reply);
    }
    // Observe replies on the real worker. Forward every message and its transfer list unchanged.
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(send, worker: Worker, args) {
        const { id, kind } = args[0] ?? {};
        if (kind === "init-wasm" && !byWorker.has(worker)) {
          const session: Session = { initialized: [], parsed: [], terminations: 0 };
          byWorker.set(worker, session);
          sessions.push(session);
        }
        const session = byWorker.get(worker);
        if (session) observeReply(worker, session, id, kind);
        return Reflect.apply(send, worker, args);
      },
    });
    Worker.prototype.terminate = new Proxy(Worker.prototype.terminate, {
      apply(terminate, worker: Worker, args) {
        const session = byWorker.get(worker);
        if (session) session.terminations++;
        return Reflect.apply(terminate, worker, args);
      },
    });
    return {
      sameModule,
      engineCount: new Set(engines).size,
      sessions,
      configure: api.setOfficeWorkerIdleTimeout,
    };
  }, `/@fs/${core}`);
}

async function openAndSearch(viewer: Locator, format: keyof typeof samples) {
  const { file, query } = samples[format];
  await replaceDocument(viewer, path.resolve("tests/fixtures", file));
  const matches = await viewer.evaluate(async (host, text) => {
    const engine = (host as VellumViewerElement).getEngine();
    return (await engine.search(text)).matches.map((match) => match.pageIndex);
  }, query);
  expect(matches).toEqual([1]);
}

test("Office viewers share an idle interval and reinitialize after repeated shutdowns (#1315)", async ({
  page,
  browserName,
}) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.goto("/?diagnostics=1");
  await expect(page.locator("vellum-viewer")).toHaveCount(2);
  const first = page.locator('section[data-locale="ko"] vellum-viewer');
  const second = page.locator('section[data-locale="en"] vellum-viewer');
  const probe = await observeSessions(page);
  const configure = (ms: number) => probe.evaluate(({ configure }, ms) => configure(ms), ms);
  const sessions = () => probe.evaluate(({ sessions }) => sessions);
  const advance = (ms: number) => page.clock.runFor(ms);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  try {
    expect(
      await probe.evaluate(({ sameModule, engineCount }) => ({ sameModule, engineCount })),
    ).toEqual({
      sameModule: true,
      engineCount: 2,
    });
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await configure(idleMs);
    if (browserName === "webkit") {
      await openAndSearch(first, "docx");
      await advance(idleMs * 2);
      await openAndSearch(second, "xlsx");
      await openAndSearch(first, "pptx");
      expect(await sessions()).toEqual([]);
      expect(errors).toEqual([]);
      return;
    }

    // Hold the first real WASM response past the idle boundary. The parser can
    // finish first, but initialization is still an outstanding worker request.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = false;
    await page.context().route(
      "**/vellum-assets/wasm/vellum_core.wasm",
      async (route) => {
        waiting = true;
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await openAndSearch(first, "docx");
      await expect.poll(() => waiting).toBe(true);
      await advance(idleMs * 2);
      expect(await sessions()).toEqual([
        { initialized: [], parsed: ["docx-layout"], terminations: 0 },
      ]);
    } finally {
      release();
    }

    const one = { initialized: [true], parsed: ["docx-layout"], terminations: 0 };
    await expect.poll(sessions, { timeout: 15_000 }).toEqual([one]);
    await advance(idleMs - 1);
    expect(await sessions()).toEqual([one]);
    await openAndSearch(second, "xlsx");
    one.parsed.push("xlsx");
    await advance(1);
    expect(await sessions()).toEqual([one]);
    await advance(idleMs - 2);
    expect(await sessions()).toEqual([one]);
    await advance(1);
    one.terminations++;
    expect(await sessions()).toEqual([one]);

    await openAndSearch(first, "pptx");
    const two = { initialized: [true], parsed: ["pptx"], terminations: 0 };
    await expect.poll(sessions).toEqual([one, two]);
    await advance(idleMs - 1);
    expect(await sessions()).toEqual([one, two]);
    await advance(1);
    two.terminations++;
    expect(await sessions()).toEqual([one, two]);

    await openAndSearch(second, "docx");
    const three = { initialized: [true], parsed: ["docx-layout"], terminations: 0 };
    await expect.poll(sessions).toEqual([one, two, three]);
    await advance(idleMs - 1);
    await configure(0);
    await advance(idleMs * 2);
    await openAndSearch(first, "xlsx");
    three.parsed.push("xlsx");
    await advance(idleMs * 2);
    expect(await sessions()).toEqual([one, two, three]);
    expect(errors).toEqual([]);
  } finally {
    await configure(0);
    await probe.dispose();
  }
});
