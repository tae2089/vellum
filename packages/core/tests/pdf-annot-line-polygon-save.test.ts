import { describe, expect, it } from "vitest";
import type { Annotation, AnnotationKind } from "../src/annotation-types.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { hasTrailerEncryptBytes } from "../src/pdf-object-parser.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { buildMinimalPdf, HAS_DUAL_WASM, reopenAndSave } from "./helpers/dual-wasm-pdf.js";

const COLOR = { r: 37, g: 99, b: 235, a: 255 };

function shape(id: string, kind: AnnotationKind, extra: Partial<Annotation> = {}): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.3 },
    color: COLOR,
    author: "Kim",
    createdAt: "2026-12-27T02:00:00Z",
    kind,
    ...extra,
  };
}

const START = { x: 0.25, y: 0.25 };
const END = { x: 0.55, y: 0.45 };
const VERTICES = [START, { x: 0.55, y: 0.25 }, END];

const arrow = (
  extra: Partial<Extract<AnnotationKind, { type: "arrow" }>> = {},
): AnnotationKind => ({
  type: "arrow",
  start: START,
  end: END,
  strokeWidth: 3,
  ...extra,
});
const polygon = (closed: boolean): AnnotationKind => ({
  type: "polygon",
  vertices: VERTICES,
  strokeWidth: 3,
  closed,
});

const byId = (annotations: Annotation[], id: string) => {
  const found = annotations.find((a) => a.id === id);
  if (!found) throw new Error(`${id} is missing: ${annotations.map((a) => a.id).join(", ")}`);
  return found;
};

function expectPoint(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  expect(actual.x).toBeCloseTo(expected.x, 4);
  expect(actual.y).toBeCloseTo(expected.y, 4);
}

function expectArrow(annotation: Annotation) {
  const { kind } = annotation;
  if (kind.type !== "arrow") throw new Error(`expected an arrow, got ${kind.type}`);
  expectPoint(kind.start, START);
  expectPoint(kind.end, END);
  expect(kind.strokeWidth).toBeCloseTo(3, 3);
  expect(annotation.color).toEqual(COLOR);
}

function expectPolygon(annotation: Annotation, closed: boolean) {
  const { kind } = annotation;
  if (kind.type !== "polygon") throw new Error(`expected a polygon, got ${kind.type}`);
  expect(kind.vertices).toHaveLength(VERTICES.length);
  kind.vertices.forEach((v, i) => {
    expectPoint(v, VERTICES[i] ?? START);
  });
  expect(kind.closed !== false).toBe(closed);
  expect(kind.strokeWidth).toBeCloseTo(3, 3);
  expect(annotation.color).toEqual(COLOR);
}

const allShapes = () => [
  shape("arrow-1", arrow()),
  shape("closed-1", polygon(true)),
  shape("open-1", polygon(false)),
];

function expectAllShapes(annotations: Annotation[]) {
  expect(annotations).toHaveLength(3);
  expectArrow(byId(annotations, "arrow-1"));
  expectPolygon(byId(annotations, "closed-1"), true);
  expectPolygon(byId(annotations, "open-1"), false);
}

describe.skipIf(!HAS_DUAL_WASM)("saving line and polygon annotations (#4623)", () => {
  it.each([0, 90, 180, 270])("keeps the shapes on a page rotated by %i", async (rotate) => {
    const { saved } = await reopenAndSave(buildMinimalPdf([], ` /Rotate ${rotate}`), allShapes);
    expectAllShapes((await reopenAndSave(saved)).annotations);
  });

  it("saves what was opened again without changing it", async () => {
    const first = await reopenAndSave(buildMinimalPdf(), allShapes);
    const second = await reopenAndSave(first.saved, (annotations) => annotations);
    expectAllShapes((await reopenAndSave(second.saved)).annotations);
  });

  it("writes the standard entries and leaves no helper entry behind", async () => {
    const { saved } = await reopenAndSave(buildMinimalPdf(), allShapes);
    const text = decodeRawLatin1(saved);
    expect(text).toMatch(/\/Subtype\s*\/Line\b/);
    expect(text).toMatch(/\/Subtype\s*\/Polygon\b/);
    expect(text).toMatch(/\/Subtype\s*\/PolyLine\b/);
    expect(text).toMatch(/\/LE\s*\[\s*\/None\s*\/OpenArrow\s*\]/);
    expect(text).not.toContain("VellumShape");
  });

  it("stores the drawing, which many programs need to show these annotations", async () => {
    const { saved } = await reopenAndSave(buildMinimalPdf(), allShapes);
    const shapes = parseAllPdfObjects(saved)
      .map((object) => decodeRawLatin1(object.bodyBytes))
      .filter((body) => /\/Subtype\s*\/(Line|Polygon|PolyLine)\b/.test(body));
    expect(shapes.length).toBeGreaterThanOrEqual(3);
    for (const body of shapes) expect(body).toMatch(/\/AP\s*<<\s*\/N\s+\d+ 0 R/);
  });

  it("keeps the shapes and the password of an encrypted file", async () => {
    const encrypted = encryptPdfBytes(buildMinimalPdf(), {
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-128",
    }).bytes;
    const { saved } = await reopenAndSave(encrypted, allShapes, "user-pw");
    expect(hasTrailerEncryptBytes(saved)).toBe(true);
    expectAllShapes((await reopenAndSave(saved, undefined, "user-pw")).annotations);
  });

  it.each([undefined, "user-pw"])("keeps replies to and from shapes (password %s)", async (pw) => {
    const plain = buildMinimalPdf();
    const bytes = pw
      ? encryptPdfBytes(plain, { userPassword: pw, ownerPassword: "o", algorithm: "aes-128" }).bytes
      : plain;
    const { saved } = await reopenAndSave(
      bytes,
      () => [
        shape("arrow-1", arrow()),
        shape("note-1", { type: "note", contents: "why?" }, { inReplyTo: "arrow-1" }),
        shape("closed-1", polygon(true), { inReplyTo: "arrow-1" }),
      ],
      pw,
    );
    const { annotations } = await reopenAndSave(saved, undefined, pw);
    expectArrow(byId(annotations, "arrow-1"));
    expectPolygon(byId(annotations, "closed-1"), true);
    expect(byId(annotations, "note-1").inReplyTo).toBe("arrow-1");
    expect(byId(annotations, "closed-1").inReplyTo).toBe("arrow-1");
  });

  it("keeps the line endings of a line made by another program", async () => {
    const pdf = buildMinimalPdf(
      [
        "<< /Type /Annot /Subtype /Line /NM (ext) /Rect [90 90 310 210] /L [100 100 300 200] /LE [/Circle /ClosedArrow] /C [1 0 0] /BS << /W 2 >> >>",
      ],
      " /Annots [5 0 R]",
    );
    const { annotations, saved } = await reopenAndSave(pdf, (a) => a);
    expect(byId(annotations, "ext").kind).toMatchObject({ head: "Circle", tail: "ClosedArrow" });
    const again = (await reopenAndSave(saved)).annotations;
    expect(byId(again, "ext").kind).toMatchObject({ head: "Circle", tail: "ClosedArrow" });
  });

  it("opens a polyline made by another program as an open polygon", async () => {
    const pdf = buildMinimalPdf(
      [
        "<< /Type /Annot /Subtype /PolyLine /NM (ext) /Rect [90 90 310 210] /Vertices [100 100 200 200 300 100] /C [1 0 0] >>",
      ],
      " /Annots [5 0 R]",
    );
    const { annotations } = await reopenAndSave(pdf);
    expect(byId(annotations, "ext").kind).toMatchObject({ type: "polygon", closed: false });
  });

  it("includes the whole stroke in the rectangle that clips the drawing", async () => {
    const flat = shape(
      "flat",
      { type: "arrow", start: { x: 0.2, y: 0.5 }, end: { x: 0.6, y: 0.5 }, strokeWidth: 4 },
      { rect: { x: 0.2, y: 0.5, width: 0.4, height: 0 } },
    );
    const { saved } = await reopenAndSave(buildMinimalPdf(), () => [flat]);
    const { rect } = byId((await reopenAndSave(saved)).annotations, "flat");
    // Head wings reach max(8, 4 * width) * sin(30deg) = 8pt to each side of the line.
    expect(rect.height * 792).toBeGreaterThanOrEqual(16);
  });

  it("still flattens the shapes into the page", async () => {
    const { saved } = await reopenAndSave(buildMinimalPdf(), allShapes, undefined, {
      flatten: true,
    });
    expect((await reopenAndSave(saved)).annotations).toEqual([]);
  });
});
