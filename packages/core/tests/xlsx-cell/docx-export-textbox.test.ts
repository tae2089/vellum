import { describe, expect, it } from "vitest";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const style = { fontSize: 12, color: "#000000", fontFamily: "sans-serif" };
const line = (text: string, y: number) => ({
  x: 80,
  y,
  width: 100,
  height: 16,
  align: "left",
  runs: [{ text, x: 0, width: 60, style }],
});
const box = { x: 72, y: 100, width: 200, height: 80, fill: "#ffffff", shapeType: "rect" };

async function exported(shape: object) {
  const page = {
    pageIndex: 0,
    width: 595,
    height: 842,
    lines: [line("BODY", 120)],
    cells: [],
    images: [],
    shapes: [shape],
    spans: [],
    links: [],
    fullText: "",
  } as unknown as DocxLayoutPage;
  const doc = {
    media: new Map(),
    pageSetup: {},
    title: "t",
    headerText: "",
    footerText: "",
  } as unknown as DocxParsedDocument;
  return decodeRawLatin1(await exportDocxLayoutToPdf([page], doc));
}

const cell = { x: 80, y: 140, width: 100, height: 20, lines: [line("CELL", 142)] };
const textBox = {
  ...box,
  text: "LABEL",
  lines: [line("FIRST", 102), line("SECOND", 118)],
  cells: [cell],
};

describe("#3414 a text box in a PDF exported from DOCX", () => {
  it("writes its own lines and table, clipped to the box, not the one-line label", async () => {
    const pdf = await exported(textBox);
    for (const text of ["(FIRST)", "(SECOND)", "(CELL)"]) expect(pdf).toContain(text);
    expect(pdf).not.toContain("(LABEL)");
    const clip = pdf.indexOf("72.00 662.00 200.00 80.00 re W n");
    expect(clip).toBeGreaterThan(0);
    expect(pdf.indexOf("(FIRST)")).toBeGreaterThan(clip);
  });

  it("lies over the body text in front of it, and under it when behind", async () => {
    const front = await exported(textBox);
    expect(front.indexOf("(FIRST)")).toBeGreaterThan(front.indexOf("(BODY)"));
    const behind = await exported({ ...textBox, behind: true });
    expect(behind.indexOf("(FIRST)")).toBeLessThan(behind.indexOf("(BODY)"));
  });

  it("turns box and text together", async () => {
    const pdf = await exported({ ...textBox, rot: 90 });
    expect(pdf).toMatch(/q\n0\.0000 -1\.0000 1\.0000 0\.0000 -530\.00 874\.00 cm/);
  });

  it("keeps the label of a shape without lines", async () => {
    expect(await exported({ ...box, text: "LABEL" })).toContain("(LABEL)");
  });
});
