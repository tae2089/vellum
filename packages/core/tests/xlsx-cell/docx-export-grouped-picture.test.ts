import { describe, expect, it } from "vitest";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const picture = { mediaPath: "word/media/a.png", x: 10, y: 20, width: 100, height: 60 };
const box = { x: 60, y: 20, width: 50, height: 60, fill: "#ffffff", shapeType: "rect" };

async function exported(grouped: boolean) {
  const image = grouped ? { ...picture, grouped } : picture;
  const page = {
    pageIndex: 0,
    width: 595,
    height: 842,
    lines: [],
    cells: [],
    images: [image],
    shapes: grouped ? [{ ...picture, shapeType: "rect", picture: image }, box] : [box],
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

const boxFill = "1.000 1.000 1.000 rg 60.00 762.00 50.00 60.00 re f";
// A missing media file is drawn as a placeholder box at the picture's place.
const placeholder = "10.00 762.00 100.00 60.00 re";

describe("#3431 a picture of a shape group in a PDF exported from DOCX", () => {
  it("is painted in its turn among the shapes, under the box laid on it", async () => {
    const pdf = await exported(true);
    const at = pdf.indexOf(placeholder);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(pdf.indexOf(boxFill));
    expect(pdf.indexOf(placeholder, pdf.indexOf(boxFill))).toBe(-1);
  });

  it("leaves a picture outside a group in front of the shapes", async () => {
    const pdf = await exported(false);
    expect(pdf.indexOf(placeholder)).toBeGreaterThan(pdf.indexOf(boxFill));
  });
});
