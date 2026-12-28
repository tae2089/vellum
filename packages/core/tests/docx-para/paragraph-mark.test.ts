import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

async function parseBody(body: string, numbering = "", settings = "", styles = "") {
  const xml = `<w:document><w:body>${body}</w:body></w:document>`;
  const encode = new TextEncoder();
  const archive = buildStoredZip([
    { name: "word/document.xml", data: encode.encode(xml) },
    ...(numbering ? [{ name: "word/numbering.xml", data: encode.encode(numbering) }] : []),
    ...(settings ? [{ name: "word/settings.xml", data: encode.encode(settings) }] : []),
    ...(styles ? [{ name: "word/styles.xml", data: encode.encode(styles) }] : []),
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
  expect(sizes).toEqual([36, 2, 10, 10, 10]);
});

test("#2837 hidden or deleted list items do not consume an extra number", async () => {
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
  // #2659 merges the visible text with the following numbered paragraph, without losing it.
  const paragraphs = parsed.blocks.filter((block) => block.kind === "paragraph");
  expect(paragraphs.flatMap((block) => block.listMarker ?? [])).toEqual(["1.", "2.", "3.", "4."]);
  expect(paragraphs[2]?.runs.map((run) => run.text).join("")).toBe("Visible");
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

test("#3365 inherits relative indent and spacing while respecting direct units and disabled flags", async () => {
  const base =
    '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:ind w:leftChars="250" w:rightChars="100" w:hangingChars="100"/><w:spacing w:line="400" w:lineRule="exact" w:beforeLines="150" w:after="80" w:afterAutospacing="1"/></w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:style>';
  const child = '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const cleared =
    '<w:style w:type="paragraph" w:styleId="Clear"><w:basedOn w:val="Child"/><w:pPr><w:ind w:leftChars="0" w:hangingChars="0"/><w:spacing w:beforeLines="0" w:afterAutospacing="off"/></w:pPr></w:style>';
  const row = (id: string, direct = "") =>
    `<w:p><w:pPr><w:pStyle w:val="${id}"/>${direct}</w:pPr><w:r><w:t>Text</w:t></w:r></w:p>`;
  const override =
    '<w:ind w:left="180" w:hanging="90"/><w:spacing w:before="80" w:afterAutospacing="off"/>';
  const doc = await parseBody(
    row("Child") + row("Child", override) + row("Clear"),
    "",
    "",
    `<w:styles>${base}${child}${cleared}</w:styles>`,
  );
  expect(doc.blocks[0]).toMatchObject({
    indentLeft: 50,
    firstLineIndent: -20,
    indentRight: 20,
    spaceBefore: 30,
    spaceAfter: 14,
  });
  expect(doc.blocks[1]).toMatchObject({
    indentLeft: 9,
    firstLineIndent: -4.5,
    indentRight: 20,
    spaceBefore: 4,
    spaceAfter: 4,
  });
  const clearedBlock = doc.blocks[2];
  expect(clearedBlock).toMatchObject({
    indentLeft: 0,
    indentRight: 20,
    spaceBefore: 0,
    spaceAfter: 4,
  });
  expect(clearedBlock?.kind === "paragraph" && (clearedBlock.firstLineIndent ?? 0)).toBe(0);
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
    runs: [{ style: { bold: true, fontSize: 10 } }],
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

test("#3373 inherited hidden paragraph marks join only the visible text", async () => {
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Hidden"/></w:style></w:styles>';
  const row = (label: string, mark = "") =>
    `<w:p><w:pPr><w:pStyle w:val="Child"/>${mark}</w:pPr><w:r><w:t>Must not leak</w:t></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve">${label}</w:t></w:r></w:p>`;
  const plain = (label: string) => `<w:p><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const doc = await parseBody(
    row("Left ") +
      plain("right") +
      row("Separate", '<w:rPr><w:vanish w:val="0"/></w:rPr>') +
      plain("line"),
    "",
    "",
    styles,
  );
  expect(
    doc.blocks.map(
      (block) => block.kind === "paragraph" && block.runs.map((run) => run.text).join(""),
    ),
  ).toEqual(["Left right", "Separate", "line"]);
});

test("#3373 respects a hidden default style on a paragraph without pPr", async () => {
  const styles =
    '<w:styles><w:style w:type="paragraph" w:default="1" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Visible"/></w:styles>';
  const body =
    '<w:p><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve">Left </w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Visible"/></w:pPr><w:r><w:t>right</w:t></w:r></w:p>';
  const doc = await parseBody(body, "", "", styles);
  expect(doc.blocks).toHaveLength(1);
  const block = doc.blocks[0];
  expect(block?.kind === "paragraph" && block.runs.map((run) => run.text).join("")).toBe(
    "Left right",
  );
});

test("#2659 a hidden paragraph mark joins the next paragraph, but a false mark and table boundary do not", async () => {
  const row = (text: string, markup = "") =>
    `<w:p>${markup}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const hidden = "<w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>";
  const visible = '<w:pPr><w:rPr><w:vanish w:val="0"/></w:rPr></w:pPr>';
  const doc = await parseBody(
    row("Left ", hidden) +
      row("middle ", hidden) +
      row("right", visible) +
      row("Before table", hidden) +
      `<w:tbl><w:tr><w:tc>${row("Cell")}</w:tc></w:tr></w:tbl>` +
      row("After table"),
  );
  expect(
    doc.blocks.map((block) =>
      block.kind === "paragraph" ? block.runs.map((run) => run.text).join("") : block.kind,
    ),
  ).toEqual(["Left middle right", "Before table", "table", "After table"]);
});
