import { describe, expect, it } from "vitest";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const box = { x: 72, y: 72, width: 100, height: 40 };
const clip = { x: 72, y: 72, width: 100, height: 10 };

async function exported(extra: object) {
  const page = {
    pageIndex: 0,
    width: 595,
    height: 842,
    lines: [],
    cells: [],
    images: [{ ...box, mediaPath: "word/media/a.png", ...extra }],
    shapes: [{ ...box, fill: "#ff0000", ...extra }],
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

describe("#3486 a drawing cut at an exact row in a PDF exported from DOCX", () => {
  it("cuts the picture and the shape at their clip", async () => {
    const pdf = await exported({ clip });
    expect(pdf.split("q 72.00 760.00 100.00 10.00 re W n")).toHaveLength(3);
    expect(pdf).toMatch(/re W n\n1\.000 0\.000 0\.000 rg [^\n]+ re f\nq\nQ\nQ/);
  });

  it("leaves drawings without a clip as they were", async () => {
    expect(await exported({})).not.toContain("re W n");
  });
});
