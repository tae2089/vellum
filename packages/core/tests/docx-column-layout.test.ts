import { expect, test } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

async function layout(body: string) {
  const xml = `<w:document><w:body>${body}</w:body></w:document>`;
  const zip = buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]);
  return layoutDocxDocument(await parseDocxArchive(zip, "columns.docx"));
}

function paragraphs(n: number) {
  return Array.from({ length: n }, (_, i) => `<w:p><w:r><w:t>Row-${i}</w:t></w:r></w:p>`).join("");
}

test("balanced column coordinates also apply to search spans and links #2409", async () => {
  const xml = `${paragraphs(6)}<w:sectPr><w:cols w:num="3" w:space="0"/></w:sectPr>`;
  const zip = buildStoredZip([
    {
      name: "word/document.xml",
      data: new TextEncoder().encode(`<w:document><w:body>${xml}</w:body></w:document>`),
    },
  ]);
  const doc = await parseDocxArchive(zip, "columns.docx");
  for (const block of doc.blocks)
    if (block.kind === "paragraph")
      for (const run of block.runs) run.hyperlink = "https://example.org";
  const { pages } = layoutDocxDocument(doc);
  expect(pages).toHaveLength(1);
  const page = pages[0];
  expect(page.links).toHaveLength(6);
  for (const [i, line] of page.lines.entries()) {
    expect(line.x).toBeCloseTo(54 + (Math.floor(i / 2) * (595 - 108)) / 3);
    expect(page.spans[i].text).toBe(`Row-${i}`);
    expect(page.spans[i].rect.left).toBeCloseTo(line.x / page.width);
    expect(page.spans[i].rect.top).toBeCloseTo(line.y / page.height);
    expect(page.links[i].rect).toEqual(page.spans[i].rect);
  }
});

test("continuous single-column content starts below both balanced columns #2409", async () => {
  const { pages } =
    await layout(`${paragraphs(6)}<w:p><w:pPr><w:sectPr><w:cols w:num="2" w:space="720"/></w:sectPr></w:pPr></w:p>
 <w:p><w:r><w:t>END</w:t></w:r></w:p><w:sectPr><w:type w:val="continuous"/></w:sectPr>`);
  expect(pages).toHaveLength(1);
  const lines = pages[0].lines;
  expect(lines.some((l) => l.x > 300)).toBe(true);
  expect(lines.at(-1)?.x).toBe(54);
  expect(lines.at(-1)?.y).toBeGreaterThanOrEqual(
    Math.max(...lines.slice(0, -1).map((l) => l.y + l.height)),
  );
});
