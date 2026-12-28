import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { justifyPositionedRuns } from "../../src/adapters/docx/docx-metrics.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2882 justified text has original spaces in search text and spans", async () => {
  const source = "ALPHA BETA WIDEWORD";
  const xml = `<w:document><w:body><w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>${source}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5000" w:h="9000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>`;
  const archive = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const page = layoutDocxDocument(await parseDocxArchive(archive, "justify.docx")).pages[0];
  expect(page?.lines.length).toBeGreaterThan(1);
  expect(page?.fullText).toBe(source);
  expect(page?.spans.map(({ text }) => text).join("")).toBe(source);
  expect(page?.spans.some(({ text, rect }) => text === " " && rect.width > 0.05)).toBe(true);
});

test("#2881 stretched gaps retain decoration and link metadata", () => {
  const style = {
    ...DEFAULT_RUN_STYLE,
    underline: true,
    strike: true,
    highlight: "#ffff00",
    shading: "#ddeeff",
  };
  const hyperlink = "https://example.org/";
  const [a, gap, b] = justifyPositionedRuns(
    [{ text: "A  B", x: 0, width: 20, style, hyperlink }],
    20,
    70,
    "justify",
    false,
  );
  expect(gap).toMatchObject({ text: "  ", style, hyperlink });
  expect(gap?.x).toBeCloseTo((a?.x ?? 0) + (a?.width ?? 0));
  expect((gap?.x ?? 0) + (gap?.width ?? 0)).toBeCloseTo(b?.x ?? 0);
  expect(gap?.width).toBeGreaterThan(50);
});
