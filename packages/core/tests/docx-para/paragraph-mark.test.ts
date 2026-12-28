import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

async function parseBody(body: string, numbering = "", settings = "") {
  const xml = `<w:document><w:body>${body}</w:body></w:document>`;
  const encode = new TextEncoder();
  const archive = buildStoredZip([
    { name: "word/document.xml", data: encode.encode(xml) },
    ...(numbering ? [{ name: "word/numbering.xml", data: encode.encode(numbering) }] : []),
    ...(settings ? [{ name: "word/settings.xml", data: encode.encode(settings) }] : []),
  ]);
  return parseDocxArchive(archive, "paragraph-mark.docx");
}

test("#2842 uses the current paragraph mark font size for empty paragraphs", async () => {
  const mark = (size: string) => `<w:p><w:pPr><w:rPr><w:sz w:val="${size}"/></w:rPr></w:pPr></w:p>`;
  const historical =
    '<w:p><w:pPr><w:rPr><w:rPrChange><w:rPr><w:sz w:val="72"/></w:rPr></w:rPrChange></w:rPr></w:pPr></w:p>';
  const parsed = await parseBody([mark("72"), mark("4"), mark("0"), historical, "<w:p/>"].join(""));
  const sizes = parsed.blocks.flatMap((block) =>
    block.kind === "paragraph" ? [block.defaultFontSize] : [],
  );
  expect(sizes).toEqual([36, 2, 11, 11, 11]);
});

test("#2837 only fully hidden list items stop consuming numbers", async () => {
  const row = (mark: string, runs = "") =>
    `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:rPr>${mark}</w:rPr></w:pPr>${runs}</w:p>`;
  const visible = "<w:r><w:t>Visible</w:t></w:r>";
  const deleted = '<w:del w:id="1"/>';
  const vanished = "<w:vanish/>";
  const parsed = await parseBody(
    [
      row("", visible),
      row(deleted, '<w:del w:id="2"><w:r><w:delText>Deleted</w:delText></w:r></w:del>'),
      row(""),
      row(vanished, "<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>"),
      row(vanished, visible),
      row('<w:vanish w:val="0"/>'),
      row("<w:rPrChange><w:rPr><w:vanish/></w:rPr></w:rPrChange>"),
    ].join(""),
    '<w:numbering><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"/></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  );
  // The visible item with a hidden paragraph mark still consumes 3, but #2768 hides its label.
  expect(
    parsed.blocks.flatMap((block) => (block.kind === "paragraph" ? (block.listMarker ?? []) : [])),
  ).toEqual(["1.", "2.", "4.", "5."]);
});

test("#2828 final-body parsing accepts tracked paragraph-mark deletions", async () => {
  const pr = (id: number) => `<w:pPr><w:rPr><w:del w:id="${id}"/></w:rPr></w:pPr>`;
  const parsed = await parseBody(
    `<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p>${pr(1)}<w:del w:id="2"><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p><w:p>${pr(3)}<w:r><w:t>Left </w:t></w:r></w:p><w:p><w:r><w:t>right</w:t></w:r></w:p>`,
  );
  const text = parsed.blocks.flatMap((block) =>
    block.kind === "paragraph" ? [block.runs.map((run) => run.text).join("")] : [],
  );
  expect(text).toEqual(["Before", "Left right"]);
});

test("#2545 paragraph units use the mark font and the computed line height", async () => {
  const pPr =
    '<w:rPr><w:sz w:val="32"/></w:rPr><w:ind w:left="0" w:leftChars="400" w:hanging="0" w:hangingChars="200" w:rightChars="100"/><w:spacing w:line="320" w:lineRule="exact" w:before="80" w:beforeLines="200" w:afterLines="100"/>';
  const doc = await parseBody(
    `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>Relative units</w:t></w:r></w:p>`,
  );
  expect(doc.blocks[0]).toMatchObject({
    indentLeft: 64,
    firstLineIndent: -32,
    indentRight: 16,
    spaceBefore: 32,
    spaceAfter: 16,
  });
});

test("#2546 automatic spacing overrides explicit twips unless switched off", async () => {
  const p =
    '<w:p><w:pPr><w:spacing w:before="40" w:after="60" w:beforeAutospacing="1" w:afterAutospacing="0"/></w:pPr><w:r><w:t>Auto spacing</w:t></w:r></w:p>';
  expect((await parseBody(p)).blocks[0]).toMatchObject({ spaceBefore: 14, spaceAfter: 3 });
  const settings =
    "<w:settings><w:compat><w:doNotUseHTMLParagraphAutoSpacing/></w:compat></w:settings>";
  expect((await parseBody(p, "", settings)).blocks[0]).toMatchObject({
    spaceBefore: 5,
    spaceAfter: 3,
  });
});

test("#2671 parses current DOCX paragraph and run properties, not revisions", async () => {
  const previousPara =
    '<w:pPrChange w:id="1"><w:pPr><w:pageBreakBefore/><w:jc w:val="right"/><w:ind w:left="3000"/></w:pPr></w:pPrChange>';
  const previousRun =
    '<w:rPrChange w:id="2"><w:rPr><w:color w:val="FF0000"/><w:sz w:val="120"/></w:rPr></w:rPrChange>';
  const doc = await parseBody(
    `<w:p><w:pPr>${previousPara}</w:pPr><w:r><w:rPr><w:b/>${previousRun}</w:rPr><w:t>Current</w:t></w:r></w:p>`,
  );
  const block = doc.blocks[0];
  expect(block).toMatchObject({
    align: "left",
    indentLeft: 0,
    runs: [{ style: { bold: true, fontSize: 11 } }],
  });
  expect(block?.kind === "paragraph" && block.pageBreakBefore).not.toBe(true);
});

test("#2601 preserves logical text and stamps the nearest direction override across a hyperlink", async () => {
  const doc = await parseBody(
    '<w:p><w:bdo w:val="rtl"><w:r><w:t>abc</w:t></w:r><w:hyperlink w:anchor="anchor"><w:r><w:t>def</w:t></w:r></w:hyperlink><w:bdo w:val="ltr"><w:r><w:t>مرحبا</w:t></w:r></w:bdo></w:bdo><w:r><w:t>after</w:t></w:r></w:p>',
  );
  const block = doc.blocks[0];
  const runs = block?.kind === "paragraph" ? block.runs : [];
  expect(runs.map(({ text }) => text)).toEqual(["abc", "def", "مرحبا", "after"]);
  expect(runs.map(({ style }) => style.directionOverride?.direction)).toEqual([
    "rtl",
    "rtl",
    "ltr",
    undefined,
  ]);
  expect(runs[0]?.style.directionOverride?.group).toBe(runs[1]?.style.directionOverride?.group);
  expect(runs[2]?.style.directionOverride?.group).not.toBe(runs[0]?.style.directionOverride?.group);
});
