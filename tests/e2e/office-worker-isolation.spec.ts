import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const timeout = 15_000;

async function sample(name: string, query: string) {
  const data = await readFile(path.resolve("tests/fixtures", name));
  return { name, query, bytes: data.toString("base64") };
}

type Session = { sent: string[]; initialized: boolean; parsed: string[]; terminations: number };

async function openViewers(page: Page, holdDocx: boolean) {
  await page.goto("/?diagnostics=1");
  await expect(page.locator("vellum-viewer")).toHaveCount(2);
  return page.evaluateHandle(
    async ({ coreUrl, holdDocx, docx, xlsx }) => {
      const entry = performance
        .getEntriesByType("resource")
        .find((item) => new URL(item.name).pathname.endsWith("/packages/core/dist/index.js"));
      const api: typeof import("../../packages/core/src/index.js") = await import(
        entry?.name ?? coreUrl
      );
      const [first, second] = Array.from(document.querySelectorAll("vellum-viewer"), (viewer) =>
        (viewer as VellumViewerElement).getEngine(),
      );
      if (
        first === second ||
        ![first, second].every((engine) => engine instanceof api.VellumEngine)
      )
        throw new Error("Expected two independent engines from the same core module");

      const sessions: Session[] = [];
      const byWorker = new Map<Worker, Session>();
      let held: Worker | undefined;
      function sessionFor(worker: Worker) {
        const existing = byWorker.get(worker);
        if (existing) return existing;
        const session: Session = { sent: [], initialized: false, parsed: [], terminations: 0 };
        byWorker.set(worker, session);
        sessions.push(session);
        worker.addEventListener("message", ({ data }) => {
          if (!data.ok) return;
          if (data.kind === "init-wasm") session.initialized = data.loaded === true;
          else session.parsed.push(data.kind);
        });
        return session;
      }
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(send, worker: Worker, args) {
          const kind = args[0]?.kind;
          if (["init-wasm", "docx-layout", "xlsx"].includes(kind))
            sessionFor(worker).sent.push(kind);
          // Only suppress the first document. Both workers still boot and initialize for real.
          if (holdDocx && !held && kind === "docx-layout") {
            held = worker;
            return;
          }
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

      // XlsxDocumentAdapter submits its parse before its first await. Wait for this
      // point rather than assuming that reading a File has already queued the job.
      let submitted = false;
      const adapter = new api.XlsxDocumentAdapter();
      const load = adapter.load.bind(adapter);
      adapter.load = (...args) => {
        const pending = load(...args);
        submitted = true;
        return pending;
      };
      second.registerAdapter(adapter);
      async function open(engine: VellumEngine, { bytes, name, query }: typeof docx) {
        const file = new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name);
        try {
          const info = await engine.load(file);
          const result = await engine.search(query);
          return { pages: info.pageCount, matches: result.matches.map((hit) => hit.pageIndex) };
        } catch (error) {
          const { errorCode, loaded } = engine.getState();
          return { code: (error as { code?: string }).code, errorCode, loaded };
        }
      }
      const firstResult = open(first, docx);
      let secondResult: ReturnType<typeof open>;
      return {
        sessions,
        startSecond() {
          secondResult = open(second, xlsx);
        },
        status: () => ({
          submitted,
          loading: [first.getState().loading, second.getState().loading],
          sessions,
        }),
        failWorker() {
          if (!held) throw new Error("No Office document in progress");
          held.dispatchEvent(new ErrorEvent("error", { cancelable: true }));
        },
        results: () => Promise.all([firstResult, secondResult]),
        reopen: () => open(first, docx),
      };
    },
    {
      coreUrl: `/@fs/${core}`,
      holdDocx,
      docx: await sample("rich-korean-sample.docx", "2026-12-24"),
      xlsx: await sample("korean-sample.xlsx", "상세 검증 코드 2026-12"),
    },
  );
}

const success = { pages: 2, matches: [1] };

async function checkFailure(page: Page, code: "OFFICE_WORKER_TIMEOUT" | "OFFICE_WORKER_FAILED") {
  const probe = await openViewers(page, true);
  const sessions = () => probe.evaluate(({ sessions }) => sessions);
  const status = () => probe.evaluate((probe) => probe.status());
  const first = {
    sent: ["init-wasm", "docx-layout"],
    initialized: true,
    parsed: [],
    terminations: 0,
  };
  try {
    await expect.poll(sessions, { timeout }).toEqual([first]);
    await probe.evaluate((probe) => probe.startSecond());
    const queued = { submitted: true, loading: [true, true], sessions: [first] };
    await expect.poll(status).toEqual(queued);
    if (code === "OFFICE_WORKER_TIMEOUT") {
      await page.clock.runFor(timeout - 1);
      expect(await status()).toEqual(queued);
      await page.clock.runFor(1);
    } else {
      await probe.evaluate((probe) => probe.failWorker());
    }
    await expect.poll(sessions, { timeout }).toEqual([
      { ...first, terminations: 1 },
      { sent: ["init-wasm", "xlsx"], initialized: true, parsed: ["xlsx"], terminations: 0 },
    ]);
    expect(await probe.evaluate((probe) => probe.results())).toEqual([
      { code, errorCode: code, loaded: false },
      success,
    ]);
  } finally {
    await probe.dispose();
  }
}

test("Office failures affect only the active document and the queued workbook remains searchable (#1536)", async ({
  page,
  browserName,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  if (browserName === "webkit") {
    const probe = await openViewers(page, false);
    try {
      await probe.evaluate((probe) => probe.startSecond());
      expect(await probe.evaluate((probe) => probe.results())).toEqual([success, success]);
      expect(await probe.evaluate((probe) => probe.reopen())).toEqual(success);
      expect(await probe.evaluate(({ sessions }) => sessions)).toEqual([]);
    } finally {
      await probe.dispose();
    }
  } else {
    const start = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await test.step("Time out an active parse", () => checkFailure(page, "OFFICE_WORKER_TIMEOUT"));
    await test.step("Reject a failed parse without a main-thread retry", () =>
      checkFailure(page, "OFFICE_WORKER_FAILED"));
  }
  expect(errors).toEqual([]);
});
