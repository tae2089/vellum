import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import {
  acceptAllTrackedChanges,
  addDocxComment,
  applyTrackedChangeDecision,
  parseDocxComments,
  parseDocxTrackedChanges,
  readDocxReviewXml,
  rejectAllTrackedChanges,
  repackageDocxReview,
} from "../src/adapters/docx/docx-review.js";
import {
  applyDocxParagraphEdits,
  buildStoredZip,
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import {
  pickDocxTemplateData,
  renderDocxTemplate,
  renderDocxTemplateXml,
} from "../src/adapters/docx/docx-template.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";
import { assertWellFormedXml } from "../src/xfa-xml-scan.js";

const enc = (s: string) => new TextEncoder().encode(s);

function makeMinimalDocx(documentXml: string, commentsXml?: string): Uint8Array {
  const files = [
    {
      name: "[Content_Types].xml",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    { name: "word/document.xml", data: enc(documentXml) },
  ];
  if (commentsXml !== undefined) files.push({ name: "word/comments.xml", data: enc(commentsXml) });
  return buildStoredZip(files);
}

describe("PR 5 — DOCX review, template, serializer & allowlist", () => {
  it("#794 handles self-closing paragraph-mark <w:ins/> without swallowing body or breaking XML", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>' +
      "<w:r><w:t>본문</w:t></w:r>" +
      '<w:ins w:id="2" w:author="B"><w:r><w:t>추가</w:t></w:r></w:ins></w:p>' +
      "</w:body></w:document>";
    const changes = parseDocxTrackedChanges(docXml);
    expect(changes).toHaveLength(2);
    expect(changes[0]?.text).toBe("");
    expect(changes[1]?.text).toBe("추가");

    const rej2 = applyTrackedChangeDecision(docXml, "2", "reject");
    assertWellFormedXml(rej2);
    expect(extractDocxParagraphTexts(rej2)).toEqual(["본문"]);

    const accepted = acceptAllTrackedChanges(docXml);
    const rejected = rejectAllTrackedChanges(docXml);
    assertWellFormedXml(accepted);
    assertWellFormedXml(rejected);
    expect(extractDocxParagraphTexts(accepted)).toEqual(["본문추가"]);
    expect(extractDocxParagraphTexts(rejected)).toEqual(["본문"]);

    const round = await readDocxReviewXml(
      await repackageDocxReview(makeMinimalDocx(docXml), { documentXml: accepted }),
    );
    assertWellFormedXml(round.documentXml);
  });

  it("#828 registers word/comments.xml in OOXML metadata/anchors and resolves nested tracked changes", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:ins w:id="1" w:author="A"><w:r><w:t>keep </w:t></w:r>' +
      '<w:del w:id="2" w:author="B"><w:r><w:delText>drop</w:delText></w:r></w:del></w:ins></w:p>' +
      "</w:body></w:document>";
    const changes = parseDocxTrackedChanges(docXml);
    expect(changes.map((c) => `${c.id}:${c.type}`)).toEqual(["1:insert", "2:delete"]);

    const accepted = acceptAllTrackedChanges(docXml);
    assertWellFormedXml(accepted);
    expect(accepted).not.toContain("<w:del");
    expect(accepted).not.toContain("<w:ins");
    expect(extractDocxParagraphTexts(accepted)).toEqual(["keep "]);

    const c = addDocxComment(null, { author: "R", date: "2026-01-01T00:00:00Z", text: "Note" });
    const saved = await repackageDocxReview(makeMinimalDocx(docXml), {
      documentXml: accepted,
      commentsXml: c.xml,
    });
    const entries = listZipEntries(saved);
    const ct = await readZipEntryText(
      saved,
      entries.find((e) => e.name === "[Content_Types].xml") as (typeof entries)[number],
    );
    const rels = await readZipEntryText(
      saved,
      entries.find((e) => e.name === "word/_rels/document.xml.rels") as (typeof entries)[number],
    );
    const doc = await readZipEntryText(
      saved,
      entries.find((e) => e.name === "word/document.xml") as (typeof entries)[number],
    );
    expect(ct).toContain("/word/comments.xml");
    expect(rels).toContain("relationships/comments");
    expect(doc).toContain('commentReference w:id="0"');
    assertWellFormedXml(ct);
    assertWellFormedXml(rels);
    assertWellFormedXml(doc);
  });

  it("#940 preserves USD $100 when appending to self-closing <w:comments/>", async () => {
    const emptySelf =
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
    const res = addDocxComment(emptySelf, {
      author: "A",
      date: "2025-01-01T00:00:00Z",
      text: "USD $100",
    });
    const saved = await repackageDocxReview(
      makeMinimalDocx(
        "<w:document><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>",
        emptySelf,
      ),
      { commentsXml: res.xml },
    );
    const read = await readDocxReviewXml(saved);
    const parsed = parseDocxComments(read.commentsXml ?? "");
    expect(parsed[0]?.text).toBe("USD $100");
  });

  it("#795 stitches adjacent split placeholders sharing a middle <w:t> run", () => {
    const xml =
      "<w:document><w:body><w:p><w:r><w:t>{{na</w:t></w:r><w:r><w:t>me}} / {{ci</w:t></w:r><w:r><w:t>ty}}</w:t></w:r></w:p></w:body></w:document>";
    const out = renderDocxTemplateXml(xml, { name: "민지", city: "서울" });
    assertWellFormedXml(out);
    expect(extractDocxParagraphTexts(out)).toEqual(["민지 / 서울"]);
  });

  it("#796 does not re-interpolate data strings containing {{city}} inside {{#if}}", () => {
    const data = { ok: true, label: "참고: {{city}}", city: "서울" };
    const direct = renderDocxTemplateXml("<w:p><w:r><w:t>{{label}}</w:t></w:r></w:p>", data);
    const insideIf = renderDocxTemplateXml(
      "<w:p><w:r><w:t>{{#if ok}}{{label}}{{/if}}</w:t></w:r></w:p>",
      data,
    );
    expect(extractDocxParagraphTexts(direct)).toEqual(["참고: {{city}}"]);
    expect(extractDocxParagraphTexts(insideIf)).toEqual(["참고: {{city}}"]);
  });

  it("#807 evaluates nested #each/#if blocks and throws with offset on mismatch", () => {
    const nestedEach =
      "<w:p><w:r><w:t>{{#each a}}[{{n}}:{{#each b}}{{this}},{{/each}}]{{/each}}</w:t></w:r></w:p>";
    const outEach = renderDocxTemplateXml(nestedEach, {
      a: [
        { n: 1, b: [1, 2] },
        { n: 2, b: [3] },
      ],
    });
    expect(extractDocxParagraphTexts(outEach)).toEqual(["[1:1,2,][2:3,]"]);

    const nestedIf = "<w:p><w:r><w:t>{{#if a}}A{{#if b}}B{{/if}}C{{/if}}</w:t></w:r></w:p>";
    const outIf = renderDocxTemplateXml(nestedIf, { a: true, b: false });
    expect(extractDocxParagraphTexts(outIf)).toEqual(["AC"]);

    expect(() =>
      renderDocxTemplateXml("<w:p><w:r><w:t>{{#if a}}broken</w:t></w:r></w:p>", { a: true }),
    ).toThrow(/Unclosed template block.*offset/);
  });

  it("#945 pickDocxTemplateData restricts top-level and repeating array fields immutably", async () => {
    const source = {
      name: "민지",
      secret: "TOP_SECRET",
      approved: true,
      items: [
        { title: "항목A", price: 100, internalCost: 42 },
        { title: "항목B", price: 200, internalCost: 84 },
      ],
    };
    const picked = pickDocxTemplateData(source, {
      name: true,
      approved: true,
      items: ["title", "price"],
    });
    expect(picked).toEqual({
      name: "민지",
      approved: true,
      items: [
        { title: "항목A", price: 100 },
        { title: "항목B", price: 200 },
      ],
    });
    expect(pickDocxTemplateData(source, {})).toEqual({});
    expect(source.secret).toBe("TOP_SECRET");

    const tpl = makeMinimalDocx(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        "<w:p><w:r><w:t>{{name}} {{secret}} {{#if approved}}OK{{/if}} {{#each items}}{{title}}:{{price}}({{internalCost}}){{/each}}</w:t></w:r></w:p>" +
        "</w:body></w:document>",
    );
    const rendered = await renderDocxTemplate(tpl, picked as Record<string, string>);
    const xml = await readZipEntryText(
      rendered,
      listZipEntries(rendered).find((e) => e.name === "word/document.xml") as ReturnType<
        typeof listZipEntries
      >[number],
    );
    expect(xml).toContain("민지");
    expect(xml).not.toContain("TOP_SECRET");
    expect(xml).not.toContain("42");
  });

  it("#929 sanitizes illegal XML 1.0 control chars and turns \\v into newline", () => {
    const dirty = "A\vB\fC\x01D";
    const tplOut = renderDocxTemplateXml("<w:p><w:r><w:t>{{x}}</w:t></w:r></w:p>", { x: dirty });
    expect(tplOut).toContain("<w:br/>");
    expect(extractDocxParagraphTexts(tplOut)).toEqual(["A\nBCD"]);
    expect(tplOut).not.toContain("\x01");
    expect(tplOut).not.toContain("\f");

    const editOut = applyDocxParagraphEdits(
      "<w:document><w:body><w:p><w:r><w:t>old</w:t></w:r></w:p></w:body></w:document>",
      [{ index: 0, text: dirty }],
    );
    expect(editOut).toContain("<w:br/>");
    expect(editOut).not.toContain("\x01");

    const commentOut = addDocxComment(null, {
      author: "A",
      date: "2026-01-01T00:00:00Z",
      text: dirty,
    });
    expect(commentOut.xml).toContain("A\nBCD");
    expect(commentOut.xml).not.toContain("\x01");
  });

  it("#925 preserves rFonts/color/sz, tabs, breaks, hyperlinks, bookmarks, footnotes & comments", () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:bookmarkStart w:id="0" w:name="bm"/>' +
      '<w:r><w:rPr><w:rFonts w:eastAsia="Batang"/><w:color w:val="FF0000"/><w:sz w:val="48"/></w:rPr>' +
      "<w:t>제목입니다</w:t></w:r>" +
      '<w:hyperlink r:id="rId2"><w:r><w:t> 링크</w:t></w:r></w:hyperlink>' +
      '<w:r><w:footnoteReference w:id="1"/></w:r>' +
      '<w:bookmarkEnd w:id="0"/></w:p>' +
      "<w:p><w:r><w:t>성명</w:t><w:tab/><w:t>홍길동</w:t><w:br/><w:t>둘째</w:t></w:r></w:p>" +
      "</w:body></w:document>";
    expect(extractDocxParagraphTexts(xml)).toEqual(["제목입니다 링크", "성명\t홍길동\n둘째"]);

    const edited = applyDocxParagraphEdits(xml, [
      { index: 0, text: "새제목입니다 링크" },
      { index: 1, text: "성명\t김철수\n둘째" },
    ]);
    assertWellFormedXml(edited);
    expect(edited).toContain('w:eastAsia="Batang"');
    expect(edited).toContain('w:val="FF0000"');
    expect(edited).toContain('w:val="48"');
    expect(edited).toContain("<w:hyperlink");
    expect(edited).toContain("w:footnoteReference");
    expect(edited).toContain("<w:bookmarkStart");
    expect(edited).toContain("<w:tab/>");
    expect(edited).toContain("<w:br/>");
  });

  it("#937 preserves tracked changes on bold-only style edits so reject restores original amount", () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>Sum:</w:t></w:r>" +
      '<w:del w:id="1" w:author="A"><w:r><w:delText>100</w:delText></w:r></w:del>' +
      '<w:ins w:id="2" w:author="B"><w:r><w:t>900</w:t></w:r></w:ins></w:p>' +
      "</w:body></w:document>";
    const styled = applyDocxParagraphEdits(xml, [{ index: 0, text: "Sum:900", bold: true }]);
    assertWellFormedXml(styled);
    expect(parseDocxTrackedChanges(styled)).toHaveLength(2);
    const rejected = rejectAllTrackedChanges(styled);
    expect(extractDocxParagraphTexts(rejected)).toEqual(["Sum:100"]);
  });

  it("#938 decodes numeric character references without double-unescaping literal entities", async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>&#xD55C;&#xAE00;</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>&amp;#xD55C;</w:t></w:r></w:p>" +
      '<w:p><w:ins w:id="1" w:author="A"><w:r><w:t>&#xD55C;&#xAE00;</w:t></w:r></w:ins></w:p>' +
      "</w:body></w:document>";
    expect(extractDocxParagraphTexts(xml)).toEqual(["한글", "&#xD55C;", "한글"]);
    expect(parseDocxTrackedChanges(xml)[0]?.text).toBe("한글");

    const saved = await repackageDocxZip(makeMinimalDocx(xml), [
      { index: 0, text: "한글", bold: true },
    ]);
    const adapter = new DocxDocumentAdapter();
    await adapter.load(
      {
        bytes: saved,
        fileName: "numref.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    const pageText = (await adapter.getPageText(0)).fullText;
    expect(pageText).toContain("한글");
    expect(pageText).toContain("&#xD55C;");
  });

  it("#930 appends new paragraphs before body-level <w:sectPr>, not inside <w:sectPrChange>", () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>first</w:t></w:r></w:p>" +
      '<w:sectPr><w:sectPrChange w:id="1"><w:sectPr><w:pgSz w:w="100"/></w:sectPr></w:sectPrChange></w:sectPr>' +
      "</w:body></w:document>";
    const out = applyDocxParagraphEdits(xml, [{ index: 99, action: "add", text: "추가" }]);
    assertWellFormedXml(out);
    expect(out.indexOf("추가")).toBeLessThan(out.indexOf("<w:sectPr>"));
    expect(out).not.toMatch(/<w:sectPrChange[^>]*>[\s\S]*추가/);
  });

  it("#939 keeps an empty <w:p/> inside a nested table cell when deleting its only paragraph", () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:tbl><w:tr><w:tc>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "<w:p><w:r><w:t>outer</w:t></w:r></w:p>" +
      "</w:tc></w:tr></w:tbl></w:body></w:document>";
    const out = applyDocxParagraphEdits(xml, [{ index: 0, action: "delete", text: "" }]);
    assertWellFormedXml(out);
    expect(out).not.toContain("<w:tc></w:tc>");
    expect(out).toContain("<w:tc><w:p></w:p></w:tc>");
    expect(out).toContain("outer");
  });
});
