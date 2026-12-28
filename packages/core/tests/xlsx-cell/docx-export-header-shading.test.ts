import { describe, expect, it } from "vitest";
import type { DocxLayoutPage } from "../../src/adapters/docx/docx-layout-types.js";
import { exportDocxLayoutToPdf } from "../../src/adapters/docx/docx-pdf-export.js";
import type { DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const style = { fontSize: 12, color: "#000000", fontFamily: "sans-serif" };
const line = (text: string, y: number) => ({
  x: 72,
  y,
  width: 100,
  height: 16,
  align: "left",
  runs: [{ text, x: 0, width: 60, style }],
});
const box = { x: 72, y: 20, width: 200, height: 16 };

describe("#3430 the shading of a header paragraph in a PDF exported from DOCX", () => {
  it("is painted under the header text, and the body's boxes after it", async () => {
    const page = {
      pageIndex: 0,
      width: 595,
      height: 842,
      lines: [],
      cells: [],
      headerFooter: [line("HEAD", 20)],
      paraBoxes: [
        { ...box, shading: "#ff0000", inHeader: true },
        { ...box, y: 100, shading: "#00ff00" },
      ],
      images: [],
      shapes: [],
      spans: [],
      links: [],
      fullText: "",
    } as unknown as DocxLayoutPage;
    const doc = { media: new Map(), pageSetup: {}, title: "t", headerText: "", footerText: "" };
    const pdf = decodeRawLatin1(
      await exportDocxLayoutToPdf([page], doc as unknown as DocxParsedDocument),
    );
    const [red, head, green] = ["1.000 0.000 0.000 rg", "(HEAD)", "0.000 1.000 0.000 rg"].map(
      (mark) => pdf.indexOf(mark),
    );
    expect(red).toBeGreaterThan(0);
    expect(red).toBeLessThan(head ?? 0);
    expect(green).toBeGreaterThan(head ?? 0);
    expect(pdf.split("1.000 0.000 0.000 rg")).toHaveLength(2);
  });
});
