import { expect, type Page, test } from "@playwright/test";
import { buildVersionPdf } from "./range-version-fixture";
import {
  frameOrigin,
  frameUrl,
  mountSandbox,
  observeSandboxPrint,
  openSandbox,
} from "./sandbox-frame-fixture";

type Edition = "A" | "B";
type Request = { type: string; requestId: string };
type ObservedWindow = Window & { sandboxRequests: Request[] };
type DelayedWindow = Window & { holdReply?: (event: MessageEvent) => void };

async function openPair(page: Page) {
  // Save and print do not return IDs. Read them where the real receiver gets
  // each request, recording only the operation type and its opaque identifier.
  await page.addInitScript((origin) => {
    if (location.origin !== origin) return;
    const log: Request[] = [];
    (window as ObservedWindow).sandboxRequests = log;
    window.addEventListener("message", ({ data, source }) => {
      if (source === parent && data?.channel === "vellum-sandbox") {
        log.push({ type: data.type, requestId: data.requestId });
      }
    });
  }, frameOrigin);
  await openSandbox(page);
  const first = await mountSandbox(page);
  const pair = await first.evaluateHandle(
    ({ host, events, requestSave, inspectSave }, pdf) => {
      document.body.style.display = "flex";
      host.id = "left";
      const other = document.createElement("vellum-sandboxed-viewer");
      other.id = "right";
      other.sandboxOrigin = host.sandboxOrigin;
      other.sandboxSrc = host.sandboxSrc;
      other.saveTimeoutMs = host.saveTimeoutMs;
      other.style.height = "100vh";
      const rightEvents: typeof events = [];
      for (const type of ["sandbox-ready", "sandbox-document-loaded", "sandbox-error"]) {
        other.addEventListener(type, (event) => rightEvents.push((event as CustomEvent).detail));
      }
      document.body.append(other);
      function load(viewer: typeof host, edition: Edition) {
        const bytes = edition === "A" ? pdf.a : pdf.b;
        return viewer.loadDocumentBytes(new Uint8Array(bytes), `plan-${edition}.pdf`);
      }
      return {
        left: { host, events, save: requestSave },
        right: {
          host: other,
          events: rightEvents,
          save: () =>
            other.requestSaveDocument().then(
              (bytes) => ({ bytes, code: null }),
              (error) => ({ bytes: null, code: error.code as string }),
            ),
        },
        load,
        inspectSave,
      };
    },
    { a: Array.from(buildVersionPdf("A")), b: Array.from(buildVersionPdf("B")) },
  );
  await expect
    .poll(() => pair.evaluate(({ left, right }) => [left.events[0]?.type, right.events[0]?.type]))
    .toEqual(["ready", "ready"]);
  return pair;
}

async function viewerFrame(page: Page, side: "left" | "right") {
  const iframe = await page.locator(`#${side} iframe`).elementHandle();
  const frame = await iframe.contentFrame();
  if (!frame) throw new Error(`Missing ${side} viewer frame`);
  return frame;
}

async function requests(page: Page, side: "left" | "right", ...types: string[]) {
  const frame = await viewerFrame(page, side);
  const log = await frame.evaluate(() => (window as ObservedWindow).sandboxRequests);
  expect(log.map((entry) => entry.type)).toEqual(types);
  return log.map((entry) => entry.requestId);
}

function expectDistinct(ids: string[]) {
  for (const id of ids) expect(id).toMatch(/\S/);
  expect(new Set(ids).size).toBe(ids.length);
}

function expectSaved(result: { header: string; pages: string[] }, edition: Edition) {
  expect(result.header).toBe("%PDF-");
  expect(result.pages).toHaveLength(2);
  expect(result.pages[0]).toContain("Project plan");
  expect(result.pages[1]).toContain("Delivery schedule");
  for (const text of result.pages) expect(text).toContain(`Edition ${edition}`);
}

function loaded(requestId: string, edition: Edition) {
  return { type: "document-loaded", requestId, title: `plan-${edition}.pdf`, pageCount: 2 };
}

const ready = { type: "ready" };
const load = "load-document";
const save = "save-document";
const print = "print-request";

test("two same-origin frames have independent documents, saves and request IDs (#1347)", async ({
  page,
}) => {
  const pair = await openPair(page);
  const leftPrint = await observeSandboxPrint(await viewerFrame(page, "left"));
  const rightPrint = await observeSandboxPrint(await viewerFrame(page, "right"));
  const result = await pair.evaluate(async ({ left, right, load, inspectSave }) => {
    const a = load(left.host, "A");
    const b = load(right.host, "B");
    const first = left.save();
    const second = right.save();
    left.host.requestPrint();
    right.host.requestPrint();
    return { a, b, first: await inspectSave(first), second: await inspectSave(second) };
  });
  expectSaved(result.first, "A");
  expectSaved(result.second, "B");
  for (const job of [leftPrint, rightPrint]) {
    await expect
      .poll(() => job.evaluate(({ jobs }) => jobs.map((pages) => pages.length)))
      .toEqual([2]);
  }
  const first = await requests(page, "left", load, save, print);
  const second = await requests(page, "right", load, save, print);
  expectDistinct([...first, ...second]);
  expect([first[0], second[0]]).toEqual([result.a, result.b]);
  const events = await pair.evaluate(({ left, right }) => [left.events, right.events]);
  expect(events).toMatchObject([
    [ready, loaded(result.a, "A")],
    [ready, loaded(result.b, "B")],
  ]);
});

test("an empty viewer's save error stays local while its sibling saves a PDF (#1347)", async ({
  page,
}) => {
  const pair = await openPair(page);
  const result = await pair.evaluate(async ({ left, right, load, inspectSave }) => {
    const b = load(right.host, "B");
    const second = right.save();
    const failure = await left.save();
    return { b, code: failure.code, saved: await inspectSave(second) };
  });
  expect(result.code).toBe("SANDBOX_REQUEST_FAILED");
  expectSaved(result.saved, "B");
  const recovered = await pair.evaluate(async ({ left, right, load, inspectSave }) => {
    const a = load(left.host, "A");
    const first = left.save();
    const second = right.save();
    return { a, first: await inspectSave(first), second: await inspectSave(second) };
  });
  expectSaved(recovered.first, "A");
  expectSaved(recovered.second, "B");
  const first = await requests(page, "left", save, load, save);
  const second = await requests(page, "right", load, save, save);
  expectDistinct([...first, ...second]);
  const events = await pair.evaluate(({ left, right }) => [left.events, right.events]);
  expect(events).toMatchObject([
    [
      ready,
      { type: "error", requestId: first[0], message: expect.stringMatching(/\S/) },
      loaded(recovered.a, "A"),
    ],
    [ready, loaded(result.b, "B")],
  ]);
});

test("replacing a frame drops its pending save and delayed events only (#1347)", async ({
  page,
}) => {
  // Install before the host listener. Ordering of capture and bubble listeners
  // on the target window itself differs between browsers.
  await page.addInitScript(() => {
    window.addEventListener("message", (event) => (window as DelayedWindow).holdReply?.(event));
  });
  const pair = await openPair(page);
  const ids = await pair.evaluate(({ left, right, load }) => ({
    a: load(left.host, "A"),
    b: load(right.host, "B"),
  }));
  await expect
    .poll(() => pair.evaluate(({ left, right }) => [left.events, right.events]))
    .toMatchObject([
      [ready, loaded(ids.a, "A")],
      [ready, loaded(ids.b, "B")],
    ]);

  // Hold actual replies for the first frame until its replacement is ready.
  // Keep the original browser events, including their sender and payload.
  const delayed = await pair.evaluateHandle(({ left, load }) => {
    const source = left.host.shadowRoot?.querySelector("iframe")?.contentWindow;
    if (!source) throw new Error("Missing initial frame");
    const held: MessageEvent[] = [];
    function delay(event: MessageEvent) {
      if (event.source !== source || event.data?.channel !== "vellum-sandbox") return;
      event.stopImmediatePropagation();
      held.push(event);
    }
    (window as DelayedWindow).holdReply = delay;
    const pending = left.save();
    const oldId = load(left.host, "A");
    return {
      oldId,
      held,
      pending,
      deliver() {
        (window as DelayedWindow).holdReply = undefined;
        for (const event of held) window.dispatchEvent(event);
      },
    };
  });
  await expect
    .poll(() => delayed.evaluate(({ held }) => held.map((event) => event.data.type)))
    .toEqual(["document-saved", "document-loaded"]);
  const previous = await requests(page, "left", load, save, load);
  expect(previous[2]).toBe(await delayed.evaluate(({ oldId }) => oldId));
  const replacement = await pair.evaluateHandle(({ left, right, load, inspectSave }, url) => {
    const sibling = right.save();
    left.host.sandboxSrc = url;
    const next = load(left.host, "B");
    const pending = left.save();
    return { next, pending, sibling, inspectSave };
  }, `${frameUrl}#replacement`);
  expect(await delayed.evaluate(async ({ pending }) => (await pending).code)).toBe(
    "SANDBOX_DISCONNECTED",
  );
  const saved = await replacement.evaluate(async ({ next, pending, sibling, inspectSave }) => ({
    next,
    replacement: await inspectSave(pending),
    other: await inspectSave(sibling),
  }));
  expectSaved(saved.replacement, "B");
  expectSaved(saved.other, "B");
  await delayed.evaluate(({ deliver }) => deliver());
  const current = await requests(page, "left", load, save);
  const sibling = await requests(page, "right", load, save);
  expectDistinct([...previous, ...current, ...sibling]);
  expect(current[0]).toBe(saved.next);
  const events = await pair.evaluate(({ left, right }) => [left.events, right.events]);
  expect(events).toMatchObject([
    [ready, loaded(ids.a, "A"), ready, loaded(saved.next, "B")],
    [ready, loaded(ids.b, "B")],
  ]);
});
