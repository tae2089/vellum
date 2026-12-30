import { describe, expect, it } from "vitest";
import { createPdfPortfolio, extractPdfAttachments, listPdfAttachments } from "../src/index.js";
import { helveticaWidth1000 } from "../src/pdf-helvetica-width.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const bytes = new Uint8Array([65, 66, 67]);
const defaultTitle = "Vellum PDF Portfolio";
const wideName = `${"W".repeat(90)}_FINAL.txt`;

/** Read only the cover's text operations, never strings from the embedded files or name tree. */
function pageLines(content: string) {
  const body = /^BT\s+\/F1\s+14\s+Tf\s+54\s+720\s+Td\s+([\s\S]*)\s+ET$/.exec(content)?.[1];
  if (!body) throw new Error("Expected a 14 pt cover starting at (54, 720)");
  const draw = /(0\s+-18\s+Td\s+)?\(((?:\\[()\\]|[^()\\])*)\)\s+Tj\s*/y;
  const lines: string[] = [];
  while (draw.lastIndex < body.length) {
    const match = draw.exec(body);
    if (!match) throw new Error("Expected a complete, escaped PDF text operation");
    expect(Boolean(match[1])).toBe(lines.length > 0);
    const text = (match[2] ?? "").replace(/\\([()\\])/g, "$1");
    expect(text).toMatch(/^[\x20-\x7e]+$/);
    let units = 0;
    for (const c of text) units += helveticaWidth1000(c.charCodeAt(0));
    expect.soft((units * 14) / 1000).toBeLessThanOrEqual(504);
    lines.push(text);
  }
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.length).toBeLessThanOrEqual(37);
  return lines;
}

function coverPages(pdf: Uint8Array) {
  const objects = new Map(
    parseIndirectObjects(pdf).map((obj) => [obj.objectNumber, obj.bodyBytes]),
  );
  const lookup = (id: string | undefined) => {
    const body = objects.get(Number(id));
    if (!body) throw new Error("Missing indirect cover object");
    return body;
  };
  const catalog = [...objects.values()]
    .map(decodeRawLatin1)
    .find((body) => /\/Type\s*\/Catalog\b/.test(body));
  const root = decodeRawLatin1(lookup(/\/Pages\s+(\d+) 0 R/.exec(catalog ?? "")?.[1]));
  const kids = /\/Kids\s*\[([^\]]*)\]/.exec(root)?.[1] ?? "";
  const pages = Array.from(kids.matchAll(/(\d+) 0 R/g), ([, pageId]) => {
    const page = decodeRawLatin1(lookup(pageId));
    expect(page).toContain("/MediaBox [0 0 612 792]");
    const font = decodeRawLatin1(lookup(/\/F1\s+(\d+) 0 R/.exec(page)?.[1]));
    expect(font).toMatch(/\/BaseFont\s*\/Helvetica\b/);
    const stream = lookup(/\/Contents\s+(\d+) 0 R/.exec(page)?.[1]);
    const bounds = splitObjectStream(stream);
    if (!bounds) throw new Error("Missing cover content stream");
    return pageLines(decodeRawLatin1(stream.subarray(bounds.dataStart, bounds.dataEnd)));
  });
  expect(pages.length).toBeGreaterThan(0);
  expect(pages).toHaveLength(Number(/\/Count\s+(\d+)/.exec(root)?.[1]));
  return pages;
}

async function portfolio(names: string[], title?: string) {
  const files = names.map((fileName) => ({ fileName, mimeType: "text/plain", bytes }));
  const pdf = createPdfPortfolio(files, title);
  const listed = listPdfAttachments(pdf);
  const extracted = await extractPdfAttachments(pdf);
  expect(listed.map((entry) => entry.fileName)).toEqual(names);
  expect(extracted.map((entry) => entry.fileName)).toEqual(names);
  expect(extracted.map((entry) => entry.id)).toEqual(listed.map((entry) => entry.id));
  for (const file of extracted) {
    expect(file.data).toEqual(bytes);
    expect(file.skippedReason).toBeUndefined();
  }
  const pages = coverPages(pdf);
  const lines = pages.flat();
  const labels = names.map((name, i) => `${i + 1}. ${name} (3 B)`);
  const expected = [title ?? defaultTitle, ...labels].join("").replace(/[^\x20-\x7e]/g, "_");
  expect(lines.join("")).toBe(expected);
  return { pages, lines };
}

describe("PDF portfolio cover layout (#1137)", () => {
  it("keeps the short name and narrow Helvetica text on one line each", async () => {
    const narrow = `${"i".repeat(120)}.txt`;
    const { pages } = await portfolio(["x.txt", narrow]);
    expect(pages).toEqual([[defaultTitle, "1. x.txt (3 B)", `2. ${narrow} (3 B)`]]);
  });

  it("wraps a wide file name and retains the final extension and byte count", async () => {
    const { lines } = await portfolio([wideName]);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.at(-1)).toMatch(/\.txt \(3 B\)$/);
  });

  it("wraps the title at the Helvetica W advance boundary", async () => {
    // A W at 14 pt advances 13.216 pt. 38 fit in 504 pt, while 39 do not.
    const { lines } = await portfolio([], "W".repeat(39));
    expect(lines).toEqual(["W".repeat(38), "W"]);
  });

  it("moves the extension with the size when only the extension would fit", async () => {
    const { lines } = await portfolio([`${"W".repeat(34)}.txt`]);
    expect(lines).toHaveLength(3);
    expect(lines.at(-1)).toMatch(/\.txt \(3 B\)$/);
  });

  it("paginates 18 long names by physical line count in file order", async () => {
    const names = Array.from({ length: 18 }, (_, i) => `${"W".repeat(90)}_${i + 1}.txt`);
    const { pages, lines } = await portfolio(names);
    expect(pages.length).toBeGreaterThan(1);
    expect(lines.filter((line) => line.endsWith(".txt (3 B)"))).toHaveLength(18);
  });

  it("moves an ordinary wrapped entry intact when only one line is left", async () => {
    const short = Array.from({ length: 35 }, (_, i) => `file-${i}.txt`);
    const { pages } = await portfolio([...short, wideName]);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(36);
    expect(pages[1]?.join("")).toBe(`36. ${wideName} (3 B)`);
  });

  it("continues an individual attachment across pages before the next file", async () => {
    const huge = `${"W".repeat(1600)}.txt`;
    const { pages, lines } = await portfolio([huge, "x.txt"]);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]?.join("")).not.toContain(".txt");
    expect(lines.at(-2)).toMatch(/\.txt \(3 B\)$/);
    expect(lines.at(-1)).toBe("2. x.txt (3 B)");
  });

  it("wraps a title across pages without repeating it or obscuring the first file", async () => {
    const title = `Cover ${"M".repeat(1700)} (final)`;
    const { pages, lines } = await portfolio(["x.txt"], title);
    expect(pages.length).toBeGreaterThan(1);
    expect(lines.at(-1)).toBe("1. x.txt (3 B)");
  });

  it("wraps visible characters before escaping parentheses and backslashes", async () => {
    const name = `${"A(B)\\C".repeat(24)}.txt`;
    const { lines } = await portfolio([name], "Cover (version 2) \\ copies");
    expect(lines[0]).toBe("Cover (version 2) \\ copies");
    expect(lines.at(-1)).toMatch(/\.txt \(3 B\)$/);
  });

  it("uses ASCII fallback only on the cover and retains the Unicode attachment name", async () => {
    const { lines } = await portfolio(["한글(보관).txt"], "첨부 목록");
    expect(lines).toEqual(["__ __", "1. __(__).txt (3 B)"]);
  });

  it("allows an exceptionally long extension to wrap while preserving its byte count", async () => {
    const { lines } = await portfolio([`x.${"W".repeat(90)}`]);
    expect(lines.at(-1)).toMatch(/\(3 B\)$/);
  });
});

it.each(["text/plain", "text/plain; charset=utf-8", "application/x-test#20demo"])(
  "#4149 roundtrips attachment MIME data through a single PDF name (%s)",
  async (mimeType) => {
    const fileName = "a.txt";
    const pdf = createPdfPortfolio([{ fileName, mimeType, bytes }]);
    expect(listPdfAttachments(pdf)).toMatchObject([{ fileName, mimeType }]);
    expect(await extractPdfAttachments(pdf)).toMatchObject([{ fileName, mimeType, data: bytes }]);
  },
);
