import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function exported(body: string, before = "", settings = "") {
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}">${before}<w:body><w:p>${body}</w:p></w:body></w:document>`,
    ...(settings
      ? { "word/settings.xml": `<w:settings xmlns:w="${W}">${settings}</w:settings>` }
      : {}),
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes, fileName: "a.docx" }, {});
  return decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
}

/** A canvas that only notes what is drawn on it, so the export takes the screen's path. */
function stubCanvas(): string[] {
  const drawn: string[] = [];
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext = () => ({
        scale: () => {},
        measureText: (text: string) => ({ width: text.length * 8 }),
        fillText: (text: string) => drawn.push(text),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
      });
    },
  );
  return drawn;
}

afterEach(() => vi.unstubAllGlobals());

const run = (text: string, rPr = "") => `<w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r>`;
const layout = (attrs: string) => `<w:eastAsianLayout w:id="1" ${attrs}/>`;

describe("#3470 run direction and East Asian layout in a PDF exported from DOCX", () => {
  it("writes a right-to-left override in the order the screen shows", async () => {
    const pdf = await exported(`<w:bdo w:val="rtl">${run("abc(d)")}</w:bdo>`);
    expect(pdf).toContain("(\\(d\\)cba) Tj");
  });

  const override = (text: string) => `<w:bdo w:val="rtl">${run(text)}</w:bdo>`;
  const utf16 = (text: string) =>
    `<${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()).join("")}>`;

  it("orders Korean text written with a font as the screen does", async () => {
    expect(await exported(override("가나다"))).toContain(utf16("다나가"));
  });

  it.each([
    ["Korean", "가나다", "다나가"],
    ["Hebrew", "אבג", "גבא"],
  ])("lets the canvas order %s text it draws", async (_name, text, visual) => {
    const drawn = stubCanvas();
    const pdf = await exported(override(text));
    // Reversing the characters as well would undo the override.
    expect(drawn).toEqual([`\u202e${text}\u202c`]);
    expect(pdf).toContain(utf16(visual));
  });

  it("draws Hebrew with digits in the screen's order, digits first", async () => {
    const drawn = stubCanvas();
    const pdf = await exported(override("אבג12"));
    expect(drawn).toEqual(["\u202eאבג\u202c"]);
    expect(pdf.indexOf("(21) Tj")).toBeGreaterThan(0);
    expect(pdf.indexOf("(21) Tj")).toBeLessThan(pdf.indexOf(utf16("גבא")));
  });

  it("leaves Hebrew without an override to the canvas as it is", async () => {
    const drawn = stubCanvas();
    await exported(run("אבג"));
    expect(drawn).toEqual(["אבג"]);
  });

  it("writes combined characters as two half-size lines between brackets", async () => {
    const pdf = await exported(run("abcd", layout('w:combine="1" w:combineBrackets="square"')));
    for (const piece of ["([) Tj", "(]) Tj", "(ab) Tj", "(cd) Tj"]) expect(pdf).toContain(piece);
    expect(pdf).not.toContain("(abcd) Tj");
    expect(pdf).toMatch(/BT \/F1 [\d.]+ Tf[^\n]*\(ab\) Tj/);
  });

  it("stands upright characters one under another", async () => {
    const pdf = await exported(run("12", layout('w:vert="1"')));
    const rows = [...pdf.matchAll(/q 1 0 0 1 [\d.]+ ([\d.]+) cm\n[^\n]*\((\d)\) Tj/g)];
    expect(rows.map((row) => row[2])).toEqual(["1", "2"]);
    expect(Number(rows[0]?.[1])).toBeGreaterThan(Number(rows[1]?.[1]));
  });

  it("leaves ordinary and left-to-right text as it was, without a page fill", async () => {
    const pdf = await exported(run("plain") + `<w:bdo w:val="ltr">${run("forward")}</w:bdo>`);
    expect(pdf).toContain("(plain) Tj");
    expect(pdf).toContain("(forward) Tj");
    expect(pdf).not.toContain(" re f");
  });

  it("fills the page with the document background before anything else", async () => {
    const pdf = await exported(
      run("white"),
      '<w:background w:color="000000"/>',
      "<w:displayBackgroundShape/>",
    );
    const fill = pdf.indexOf("0.000 0.000 0.000 rg 0 0 ");
    expect(fill).toBeGreaterThan(0);
    expect(fill).toBeLessThan(pdf.indexOf("(white) Tj"));
  });
});

describe("#3559 overridden text keeps its reading order for readers of the PDF", () => {
  it("names the logical text around the reversed glyphs, and only there", async () => {
    const pdf = await exported('<w:bdo w:val="rtl"><w:r><w:t>abc</w:t></w:r></w:bdo>');
    expect(pdf).toContain("/Span << /ActualText <FEFF006100620063> >> BDC");
    expect(pdf.indexOf("EMC")).toBeGreaterThan(pdf.indexOf("(cba) Tj"));
    expect(await exported("<w:r><w:t>abc</w:t></w:r>")).not.toContain("ActualText");
  });
});
