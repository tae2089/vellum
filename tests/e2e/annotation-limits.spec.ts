import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import type { Annotation } from "../../packages/core/src/index.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

async function openWorker(page: Page) {
  await page.goto("/");
  return page.evaluateHandle(
    async ({ apiUrl, pdf }) => {
      const api: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const client = new api.PdfWorkerClient();
      await client.init(new URL("/vellum-assets/wasm", location.href).href);
      await client.open(new Uint8Array(pdf), "annotations.pdf");

      function note(id: string, revision: number): Annotation {
        return {
          id,
          pageIndex: 0,
          rect: { x: 0.1, y: 0.2, width: 0.1, height: 0.05 },
          color: { r: 30, g: 88, b: 100, a: 255 },
          author: null,
          createdAt: null,
          kind: { type: "note", contents: String(revision) },
        };
      }

      async function failure(operation: () => Promise<unknown>) {
        try {
          await operation();
          return "resolved";
        } catch (error) {
          return error instanceof api.VellumError ? error.code : "unexpected";
        }
      }

      return { client, note, failure, isSafeImage: api.isSafeAnnotationImageDataUrl };
    },
    { apiUrl, pdf: Array.from(buildTextPdf(1)) },
  );
}

const test = base.extend<{ session: Awaited<ReturnType<typeof openWorker>> }>({
  session: async ({ page }, use) => {
    const session = await openWorker(page);
    try {
      await use(session);
    } finally {
      await session.evaluate(({ client }) => client.dispose());
      await session.dispose();
    }
  },
});

test("the 5,000 mark limit allows replacements and rejects excess edits atomically (#1280)", async ({
  session,
}) => {
  const report = await session.evaluate(async ({ client, note, failure }) => {
    const square = (index: number, title = "Initial") =>
      `<square name="m${index}" page="0" rect="12,24,44,52" title="${title}"/>`;
    const xfdf = (body: string) =>
      `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>${body}</annots></xfdf>`;
    const batch = (count: number) =>
      xfdf(Array.from({ length: count }, (_, i) => square(i)).join(""));

    const imported = await client.importXfdf(batch(5000), { mode: "replace" });
    const merged = await client.importXfdf(xfdf(square(0, "Updated")), { mode: "merge" });
    const atLimit = await client.listAnnotations();
    const replaced = atLimit.filter((item) => item.id === "m0");
    await client.removeAnnotation("m4999");
    const below = (await client.listAnnotations()).length;
    const added = (await client.addAnnotation(note("m4999", 0))) === "m4999";
    const baseline = await client.exportAnnotationsJson();
    await client.updateAnnotation(note("m4999", 1));
    const updated = await client.exportAnnotationsJson();
    await client.undo();

    // Keep both stacks nonempty. The merge would change an existing mark
    // before adding the new one if the Worker committed a partial batch.
    async function attempt(operation: () => Promise<unknown>) {
      const code = await failure(operation);
      return {
        code,
        unchanged: (await client.exportAnnotationsJson()) === baseline,
        history: await client.getHistoryState(),
      };
    }
    const add = await attempt(() => client.addAnnotation(note("extra", 0)));
    const merge = await attempt(() =>
      client.importXfdf(xfdf(square(0, "Pending") + square(5000)), { mode: "merge" }),
    );
    const replace = await attempt(() => client.importXfdf(batch(5001), { mode: "replace" }));
    const restoredUpdate =
      (await client.redo()) && (await client.exportAnnotationsJson()) === updated;
    await client.undo();
    await client.undo();
    const afterUndo = (await client.listAnnotations()).length;
    const restoredAdd =
      (await client.redo()) && (await client.exportAnnotationsJson()) === baseline;
    return {
      imported,
      merged,
      size: atLimit.length,
      sameId: replaced.length === 1 && replaced[0]?.author === "Updated",
      below,
      added,
      modified: baseline !== updated,
      add,
      merge,
      replace,
      restoredUpdate,
      afterUndo,
      restoredAdd,
    };
  });
  const preserved = { unchanged: true, history: { canUndo: true, canRedo: true } };
  expect(report).toEqual({
    imported: 5000,
    merged: 1,
    size: 5000,
    sameId: true,
    below: 4999,
    added: true,
    modified: true,
    add: { code: "ANNOTATION_FAILED", ...preserved },
    merge: { code: "XFDF_IMPORT_FAILED", ...preserved },
    replace: { code: "XFDF_IMPORT_FAILED", ...preserved },
    restoredUpdate: true,
    afterUndo: 4999,
    restoredAdd: true,
  });
});

test("XFDF replacement on a rotated page is one undoable operation (#1280)", async ({
  session,
}) => {
  const report = await session.evaluate(async ({ client, note }) => {
    const { pages } = await client.rotatePage(0, 90);
    await client.addAnnotation(note("original", 0));
    const before = await client.exportAnnotationsJson();
    const imported = await client.importXfdf(
      `<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>
        <square name="first" page="0" rect="12,24,44,52"/>
        <square name="second" page="0" rect="80,96,120,140"/>
      </annots></xfdf>`,
      { mode: "replace" },
    );
    const squares = await client.listAnnotations();
    const after = await client.exportAnnotationsJson();
    const undone = (await client.undo()) && (await client.exportAnnotationsJson()) === before;
    const redone = (await client.redo()) && (await client.exportAnnotationsJson()) === after;
    return {
      rotation: pages[0]?.rotation,
      imported,
      replaced:
        squares.length === 2 &&
        squares.every((item) => item.kind.type === "rectangle") &&
        squares.some((item) => item.id === "first") &&
        squares.some((item) => item.id === "second"),
      undone,
      redone,
    };
  });
  expect(report).toEqual({ rotation: 90, imported: 2, replaced: true, undone: true, redone: true });
});

test("only the latest 200 updates can be undone and redone (#1280)", async ({ session }) => {
  const report = await session.evaluate(async ({ client, note }) => {
    await client.addAnnotation(note("revision", 0));
    let updates = 0;
    for (let index = 1; index <= 205; index++) {
      if (await client.updateAnnotation(note("revision", index))) updates++;
    }
    async function replay(direction: "undo" | "redo", revision: number) {
      let steps = 0;
      while (steps < 201 && (await client[direction]())) steps++;
      const marks = await client.listAnnotations();
      const kind = marks[0]?.kind;
      return {
        steps,
        correct: marks.length === 1 && kind?.type === "note" && kind.contents === String(revision),
        history: await client.getHistoryState(),
      };
    }
    return { updates, undo: await replay("undo", 5), redo: await replay("redo", 205) };
  });
  expect(report).toEqual({
    updates: 205,
    undo: { steps: 200, correct: true, history: { canUndo: false, canRedo: true } },
    redo: { steps: 200, correct: true, history: { canUndo: true, canRedo: false } },
  });
});

test("stamp and signature edits share the 20 MiB image limit (#1280)", async ({ session }) => {
  const report = await session.evaluate(async ({ client, note, failure, isSafeImage }) => {
    // Generate an ordinary PNG locally. Encoders vary across browsers, so use
    // the actual URL length to choose the final whole image that fits.
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const pixels = context.createImageData(canvas.width, canvas.height);
    let seed = 73;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.data[i] = seed >>> 24;
      pixels.data[i + 1] = (seed >>> 16) & 255;
      pixels.data[i + 2] = (seed >>> 8) & 255;
      pixels.data[i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    const image = canvas.toDataURL("image/png");
    if (!isSafeImage(image) || image.length < 1024 * 1024) {
      throw new Error("Unexpected synthetic PNG size");
    }
    const capacity = Math.floor((20 * 1024 * 1024) / image.length);
    function stamp(id: string, imageDataUrl: string | null): Annotation {
      return { ...note(id, 0), kind: { type: "stamp", label: "PROOF", imageDataUrl } };
    }
    await client.addAnnotation(stamp("slot", null));
    for (let i = 0; i < capacity; i++) {
      const mark = stamp(`image-${i}`, image);
      if (i % 2) mark.kind = { type: "signature", imageDataUrl: image };
      await client.addAnnotation(mark);
    }
    await client.addAnnotation(note("probe", 0));
    await client.undo();
    const add = await failure(() => client.addAnnotation(stamp("overflow", image)));
    const update = await failure(() => client.updateAnnotation(stamp("slot", image)));
    const history = await client.getHistoryState();
    const restored = await client.redo();
    await client.undo();
    // Drop the image additions through history before inspecting the store.
    // No large image payload crosses back to the Playwright test process.
    let removed = 0;
    for (let i = 0; i < capacity; i++) {
      if (await client.undo()) removed++;
    }
    const remaining = await client.listAnnotations();
    const slot = remaining[0];
    return {
      add,
      update,
      history,
      restored,
      undidImages: removed === capacity,
      unchanged:
        remaining.length === 1 &&
        slot?.id === "slot" &&
        slot.kind.type === "stamp" &&
        !slot.kind.imageDataUrl,
      retry: await client.updateAnnotation(stamp("slot", image)),
    };
  });
  expect(report).toEqual({
    add: "ANNOTATION_FAILED",
    update: "ANNOTATION_FAILED",
    history: { canUndo: true, canRedo: true },
    restored: true,
    undidImages: true,
    unchanged: true,
    retry: true,
  });
});
