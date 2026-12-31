import { describe, expect, it } from "vitest";
import type { Annotation, AnnotationKind } from "../src/annotation-types.js";
import { encryptPdfBytes, type PdfEncryptionAlgorithm } from "../src/pdf-encryption.js";
import { hasTrailerEncryptBytes } from "../src/pdf-object-parser.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { SaveDocumentOptions } from "../src/types.js";
import { listStoreAnnotations } from "../src/worker/annotation-store-bridge.js";
import { runWorkerSaveDocument } from "../src/worker/pdf-worker-save.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import {
  clearImportedPdfAnnotations,
  getImportedPdfAnnotations,
} from "../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../src/worker/pdfium-page-ops.js";
import {
  buildMinimalPdf,
  HAS_DUAL_WASM,
  loadDualWasm,
  reopenAndSave,
} from "./helpers/dual-wasm-pdf.js";

function mark(id: string, kind: AnnotationKind, extra: Partial<Annotation> = {}): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.3 },
    color: { r: 37, g: 99, b: 235, a: 255 },
    author: "Kim",
    createdAt: "2026-12-27T02:00:00Z",
    kind,
    ...extra,
  };
}

const arrow = mark("arrow", {
  type: "arrow",
  start: { x: 0.25, y: 0.25 },
  end: { x: 0.55, y: 0.45 },
  strokeWidth: 3,
});
const rectangle = mark("rectangle", { type: "rectangle", strokeWidth: 2 });
const reply = mark("reply", { type: "note", contents: "Why?" }, { inReplyTo: "arrow" });

const withAnnots = (...bodies: string[]) =>
  buildMinimalPdf(bodies, ` /Annots [${bodies.map((_, i) => `${i + 5} 0 R`).join(" ")}]`);

const bodyWith = (pdf: Uint8Array, pattern: RegExp) =>
  parseAllPdfObjects(pdf)
    .map((object) => decodeRawLatin1(object.bodyBytes))
    .find((body) => pattern.test(body)) ?? "";

/** Saves through every step of the worker, including the one that applies the new password. */
async function saveWithPipeline(
  bytes: Uint8Array,
  password: string,
  annotations: Annotation[],
  options: SaveDocumentOptions,
): Promise<Uint8Array> {
  const { pdfium, core } = await loadDualWasm();
  const handle = loadPdfBytesHandle(pdfium, bytes, password);
  const doc = preparePdfDocument(pdfium, handle, "sample.pdf", undefined, core, bytes);
  try {
    const { docHandle } = handle;
    const { pages } = doc.info;
    const saveOptions = { includeAnnotations: true, ...options };
    const saved = runWorkerSaveDocument(
      {
        requireDoc: () => ({ pdfium, docHandle, pages }),
        readDocBytes: () => bytes,
        isDirty: () => true,
        getPassword: () => password,
      },
      saveOptions,
      () =>
        bakeAnnotationsAndSave(
          pdfium,
          docHandle,
          pages,
          [...listStoreAnnotations(core, doc.storeHandle), ...annotations],
          saveOptions,
          password,
          undefined,
          getImportedPdfAnnotations(doc.storeHandle),
        ),
      (b) => b,
      (b) => b,
    );
    return new Uint8Array(saved);
  } finally {
    clearImportedPdfAnnotations(doc.storeHandle);
    core._vellum_rs_store_destroy(doc.storeHandle);
    pdfium._FPDF_CloseDocument(handle.docHandle);
    pdfium._free(handle.dataPtr);
  }
}

const encrypt = (algorithm: PdfEncryptionAlgorithm, userPassword: string) =>
  encryptPdfBytes(buildMinimalPdf(), { userPassword, ownerPassword: "owner-pw", algorithm }).bytes;

const LINE =
  "/Type /Annot /Subtype /Line /Rect [90 90 310 210] /L [100 100 300 200] /C [1 0 0] /T (Lee)";
const EXTRAS =
  "/IC [0 1 0] /BS << /W 2 /S /D /D [6 3] >> /IT /LineDimension /F 68 /Subj (Size) /LL 12";

describe.skipIf(!HAS_DUAL_WASM)("lines and polygons made by other programs", () => {
  it.each([
    ["Line", `<< ${LINE} /NM (ext) /LE [/Butt /Diamond] ${EXTRAS} >>`],
    [
      "PolyLine",
      `<< /Type /Annot /Subtype /PolyLine /NM (ext) /Rect [90 90 310 210] /Vertices [100 100 200 200 300 100] /LE [/Circle /Square] /RC (<p>x</p>) ${EXTRAS} >>`,
    ],
    [
      "Polygon",
      `<< /Type /Annot /Subtype /Polygon /NM (ext) /Rect [90 90 310 210] /Vertices [100 100 200 200 300 100] /BE << /S /C /I 1 >> ${EXTRAS} >>`,
    ],
  ])("keeps every entry of an untouched %s when something else is added", async (name, body) => {
    const { saved } = await reopenAndSave(withAnnots(body), (all) => [...all, rectangle]);
    const kept = bodyWith(saved, new RegExp(`/Subtype\\s*/${name}\\b`));
    for (const key of ["IC", "BS", "IT", "Subj", "LL"]) expect(kept, key).toContain(`/${key}`);
    expect(kept).toMatch(/\/F\s+68\b/);
    if (name !== "Polygon") expect(kept).toContain("/LE");
    const reopened = (await reopenAndSave(saved)).annotations.map((a) => a.id).sort();
    expect(reopened).toEqual(["ext", "rectangle"]);
  });

  it("writes the change when the line was edited", async () => {
    const { saved } = await reopenAndSave(withAnnots(`<< ${LINE} /NM (ext) >>`), (all) =>
      all.map((a) => ({ ...a, color: { r: 0, g: 0, b: 255, a: 255 } })),
    );
    const { annotations } = await reopenAndSave(saved);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]?.color).toEqual({ r: 0, g: 0, b: 255, a: 255 });
  });

  it("removes a line that was deleted", async () => {
    const { saved } = await reopenAndSave(withAnnots(`<< ${LINE} /NM (ext) >>`), () => []);
    expect((await reopenAndSave(saved)).annotations).toEqual([]);
  });

  it("links a reply to an untouched line that has no name", async () => {
    let lineId = "";
    const { saved } = await reopenAndSave(withAnnots(`<< ${LINE} ${EXTRAS} >>`), (all) => {
      lineId = all[0]?.id ?? "";
      return [...all, { ...reply, inReplyTo: lineId }];
    });
    const { annotations } = await reopenAndSave(saved);
    expect(annotations.find((a) => a.id === "reply")?.inReplyTo).toBe(lineId);
    expect(bodyWith(saved, /\/Subtype\s*\/Line\b/)).toContain("/LL");
  });

  it("saves a file whose polyline has no vertices", async () => {
    const pdf = withAnnots(
      "<< /Type /Annot /Subtype /PolyLine /NM (curve) /Rect [90 90 310 210] /Path [[100 100] [200 200]] >>",
    );
    const { saved } = await reopenAndSave(pdf, (all) => [...all, rectangle]);
    expect(bodyWith(saved, /\/Subtype\s*\/PolyLine\b/)).toContain("/Path");
    expect((await reopenAndSave(saved)).annotations.map((a) => a.id)).toContain("rectangle");
  });

  it("tells apart the endings of two lines with the same rectangle", async () => {
    const line = (id: string, points: string, endings: string) =>
      `<< /Type /Annot /Subtype /Line /NM (${id}) /Rect [90 90 310 210] /L [${points}] /LE [${endings}] /C [1 0 0] >>`;
    const { annotations } = await reopenAndSave(
      withAnnots(
        line("up", "100 100 300 200", "/Circle /None"),
        line("down", "100 200 300 100", "/None /Square"),
      ),
    );
    const kindOf = (id: string) => annotations.find((a) => a.id === id)?.kind;
    expect(kindOf("up")).toMatchObject({ head: "Circle", tail: "None" });
    expect(kindOf("down")).toMatchObject({ head: "None", tail: "Square" });
  });
});

describe.skipIf(!HAS_DUAL_WASM)("arrows in protected files", () => {
  const algorithms: PdfEncryptionAlgorithm[] = ["rc4-128", "aes-128", "aes-256"];

  it.each(
    algorithms.flatMap((algorithm) => [
      { algorithm, user: "", open: "" },
      { algorithm, user: "user-pw", open: "owner-pw" },
    ]),
  )("saves with $algorithm, opened with '$open'", async ({ algorithm, user, open }) => {
    const { saved } = await reopenAndSave(encrypt(algorithm, user), () => [arrow, rectangle], open);
    expect(hasTrailerEncryptBytes(saved)).toBe(true);
    const { annotations } = await reopenAndSave(saved, undefined, user);
    expect(annotations.map((a) => [a.id, a.author]).sort()).toEqual([
      ["arrow", "Kim"],
      ["rectangle", "Kim"],
    ]);
  });

  it.each([
    ["shapes", [arrow, rectangle]],
    ["replies", [arrow, rectangle, reply]],
  ])("keeps %s when the save sets a new password", async (_name, annotations) => {
    const saved = await saveWithPipeline(encrypt("aes-128", "user-pw"), "user-pw", annotations, {
      encryption: { userPassword: "new-pw", algorithm: "aes-256" },
    });
    expect(hasTrailerEncryptBytes(saved)).toBe(true);
    const reopened = (await reopenAndSave(saved, undefined, "new-pw")).annotations;
    expect(reopened.map((a) => a.id).sort()).toEqual(annotations.map((a) => a.id).sort());
    if (annotations.includes(reply)) {
      expect(reopened.find((a) => a.id === "reply")?.inReplyTo).toBe("arrow");
    }
  });
});
