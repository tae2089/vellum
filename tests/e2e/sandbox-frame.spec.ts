import { expect, test } from "@playwright/test";
import { buildVersionPdf } from "./range-version-fixture";
import {
  frameOrigin,
  frameUrl,
  hostOrigin,
  mountSandbox,
  observeSandboxPrint,
  openSandbox,
} from "./sandbox-frame-fixture";

type Session = Awaited<ReturnType<typeof mountSandbox>>;
const pdf = buildVersionPdf("A");

function expectEdition(result: { header: string; pages: string[] }, edition: "A" | "B") {
  expect(result.header).toBe("%PDF-");
  expect(result.pages).toHaveLength(2);
  expect(result.pages[0]).toContain("Project plan");
  expect(result.pages[1]).toContain("Delivery schedule");
  for (const text of result.pages) expect(text).toContain(`Edition ${edition}`);
}

function saveCode(session: Session) {
  return session.evaluate(async ({ pending }) => (await pending)?.code);
}

function eventLog(session: Session) {
  return session.evaluate(({ events }) => events);
}

async function retrySave(session: Session) {
  const result = await session.evaluate(
    ({ host, requestSave, inspectSave }, bytes) => {
      host.saveTimeoutMs = 15000;
      host.loadDocumentBytes(new Uint8Array(bytes), "retry.pdf");
      return inspectSave(requestSave());
    },
    Array.from(buildVersionPdf("B")),
  );
  expectEdition(result, "B");
}

const errorEvent = expect.objectContaining({
  type: "error",
  message: expect.stringMatching(/\S/),
  requestId: expect.stringMatching(/\S/),
});

test("an immediate sandbox load and save reopen correctly and print both pages (#1155)", async ({
  page,
}) => {
  const { requests } = await openSandbox(page);
  const session = await mountSandbox(page, { pdf, save: true });
  const saved = await session.evaluate(({ pending, inspectSave }) => {
    if (!pending) throw new Error("Missing queued save");
    return inspectSave(pending);
  });
  expectEdition(saved, "A");
  expect(requests).toEqual([frameUrl]);
  const { loadId, length } = await session.evaluate(({ loadId, input }) => ({
    loadId,
    length: input.byteLength,
  }));
  expect(loadId).toBeTruthy();
  expect(length).toBe(pdf.length);
  const iframe = page.locator("vellum-sandboxed-viewer iframe");
  await expect(iframe).toHaveAttribute("src", frameUrl);
  await expect(iframe).toHaveAttribute("allow", /cross-origin-isolated/);
  await expect(iframe).toHaveAttribute("sandbox", /allow-modals/);
  const frame = page.frame({ url: frameUrl });
  if (!frame) throw new Error("The sandbox frame did not load");
  expect(await frame.evaluate(() => location.origin)).toBe(frameOrigin);
  await expect(frame.locator('vellum-viewer .page-slot[data-page="0"] .text-layer')).toContainText(
    "Edition A",
  );

  const print = await observeSandboxPrint(frame);
  await session.evaluate(({ host }) => host.requestPrint());
  await expect.poll(() => print.evaluate(({ jobs }) => jobs.length), { timeout: 15000 }).toBe(1);
  const { distinct, pages } = await print.evaluate(({ inspect }) => inspect());
  expect(distinct).toBe(2);
  expect(pages).toHaveLength(2);
  for (const sheet of pages) {
    expect(sheet).toMatchObject({ png: true, blue: true });
    expect(sheet.width).toBeGreaterThanOrEqual(600);
    expect(sheet.height).toBeGreaterThanOrEqual(440);
  }
  expect(await eventLog(session)).toMatchObject([
    { type: "ready" },
    { type: "document-loaded", requestId: loadId, pageCount: 2, title: "project.pdf" },
  ]);
});

test("the sandbox saves each queued edition before opening the next one (#1166)", async ({
  page,
}) => {
  const { release } = await openSandbox(page, true);
  const session = await mountSandbox(page, { pdf, save: true });
  const second = await session.evaluateHandle(
    ({ host, requestSave, inspectSave }, bytes) => {
      const id = host.loadDocumentBytes(new Uint8Array(bytes), "revised.pdf");
      return { id, pending: requestSave(), inspectSave };
    },
    Array.from(buildVersionPdf("B")),
  );
  release();
  const firstSave = await session.evaluate(({ pending, inspectSave }) => {
    if (!pending) throw new Error("Missing first save");
    return inspectSave(pending);
  });
  expectEdition(firstSave, "A");
  expectEdition(await second.evaluate(({ pending, inspectSave }) => inspectSave(pending)), "B");
  const firstId = await session.evaluate(({ loadId }) => loadId);
  const secondId = await second.evaluate(({ id }) => id);
  expect(secondId).not.toBe(firstId);
  expect(await eventLog(session)).toMatchObject([
    { type: "ready" },
    { type: "document-loaded", requestId: firstId, title: "project.pdf" },
    { type: "document-loaded", requestId: secondId, title: "revised.pdf" },
  ]);
});

test("a sandbox save without a document fails once and permits a retry (#1166)", async ({
  page,
}) => {
  await openSandbox(page);
  const session = await mountSandbox(page, { save: true });
  expect(await saveCode(session)).toBe("SANDBOX_REQUEST_FAILED");
  expect(await eventLog(session)).toEqual([expect.objectContaining({ type: "ready" }), errorEvent]);
  await retrySave(session);
  expect((await eventLog(session)).map((event) => event.type)).toEqual([
    "ready",
    "error",
    "document-loaded",
  ]);
});

test("expired saves leave the queue before the sandbox is ready (#1166)", async ({ page }) => {
  const { release } = await openSandbox(page, true);
  const session = await mountSandbox(page, { save: true, timeout: 100 });
  try {
    expect(await saveCode(session)).toBe("SANDBOX_TIMEOUT");
    expect(await eventLog(session)).toEqual([errorEvent]);
  } finally {
    release();
  }
  // A late replay of the expired save would emit another error before this load.
  await retrySave(session);
  expect((await eventLog(session)).map((event) => event.type)).toEqual([
    "error",
    "ready",
    "document-loaded",
  ]);
});

test("disconnecting rejects all outstanding saves without a timeout event (#1166)", async ({
  page,
}) => {
  const { release } = await openSandbox(page, true);
  try {
    const session = await mountSandbox(page, { save: true });
    const codes = await session.evaluate(async ({ host, pending, requestSave }) => {
      const second = requestSave();
      host.remove();
      return [(await pending)?.code, (await second).code];
    });
    expect(codes).toEqual(["SANDBOX_DISCONNECTED", "SANDBOX_DISCONNECTED"]);
    expect(await eventLog(session)).toEqual([]);
  } finally {
    release();
  }
});

for (const config of [
  { label: "mismatched origins", src: frameUrl, origin: "http://localhost:5175" },
  { label: "host origin", src: `${hostOrigin}/embed.html`, origin: hostOrigin },
]) {
  test(`no sandbox frame is created with ${config.label} (#1166)`, async ({ page }) => {
    const { requests } = await openSandbox(page);
    const session = await mountSandbox(page, { ...config, save: true });
    await session.evaluate(({ host }) => host.updateComplete);
    await expect(page.locator("vellum-sandboxed-viewer iframe")).toHaveCount(0);
    expect(requests).toEqual([]);
    expect(await saveCode(session)).toBe("SANDBOX_CONFIGURATION");
    expect(await eventLog(session)).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringMatching(/\S/) }),
    );
  });
}
