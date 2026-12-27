import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import {
  acceptAllTrackedChanges,
  addDocxComment,
  applyTrackedChangeDecision,
  assertValidDocxCommentId,
  parseDocxComments,
  parseDocxTrackedChanges,
  readDocxReviewXml,
  rejectAllTrackedChanges,
  repackageDocxReview,
} from "../src/adapters/docx/docx-review.js";
import { ensureDocxCommentsRegistered } from "../src/adapters/docx/docx-review-xml.js";
import { buildStoredZip, extractDocxParagraphTexts } from "../src/adapters/docx/docx-serializer.js";
import { VellumError } from "../src/errors.js";
import { assertWellFormedXml } from "../src/xfa-xml-scan.js";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);

const DOC_WRAP = (body: string) =>
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  `<w:body>${body}</w:body></w:document>`;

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

describe("Phase 99-2 — #1355 DOCX paragraph mark tracked-change merge", () => {
  const delMarkXml = DOC_WRAP(
    '<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:del w:id="8" w:author="Kim"/></w:rPr></w:pPr>' +
      "<w:r><w:rPr><w:b/></w:rPr><w:t>First</w:t></w:r></w:p>" +
      "<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Second</w:t></w:r></w:p>",
  );

  const insMarkXml = DOC_WRAP(
    '<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:ins w:id="9" w:author="Lee"/></w:rPr></w:pPr>' +
      "<w:r><w:rPr><w:b/></w:rPr><w:t>First</w:t></w:r></w:p>" +
      "<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Second</w:t></w:r></w:p>",
  );

  it("merges paragraphs when accepting w:pPr/w:rPr/w:del and keeps separate on reject", () => {
    const acceptedAll = acceptAllTrackedChanges(delMarkXml);
    assertWellFormedXml(acceptedAll);
    expect(extractDocxParagraphTexts(acceptedAll)).toEqual(["FirstSecond"]);
    expect(acceptedAll).toContain("<w:b/>");
    expect(acceptedAll).toContain("<w:i/>");
    expect(acceptedAll).toContain('w:val="center"');
    expect(acceptedAll).not.toContain("<w:del");

    const acceptedOne = applyTrackedChangeDecision(delMarkXml, "8", "accept");
    assertWellFormedXml(acceptedOne);
    expect(extractDocxParagraphTexts(acceptedOne)).toEqual(["FirstSecond"]);
    expect(acceptedOne).toContain("<w:b/>");
    expect(acceptedOne).toContain("<w:i/>");

    const rejectedAll = rejectAllTrackedChanges(delMarkXml);
    assertWellFormedXml(rejectedAll);
    expect(extractDocxParagraphTexts(rejectedAll)).toEqual(["First", "Second"]);
    expect(rejectedAll).toContain('w:val="center"');
    expect(rejectedAll).toContain("<w:b/>");
    expect(rejectedAll).toContain("<w:i/>");
    expect(rejectedAll).not.toContain("<w:del");

    const rejectedOne = applyTrackedChangeDecision(delMarkXml, "8", "reject");
    assertWellFormedXml(rejectedOne);
    expect(extractDocxParagraphTexts(rejectedOne)).toEqual(["First", "Second"]);
    expect(rejectedOne).not.toContain("<w:del");
  });

  it("merges paragraphs when rejecting w:pPr/w:rPr/w:ins and keeps separate on accept", () => {
    const rejectedAll = rejectAllTrackedChanges(insMarkXml);
    assertWellFormedXml(rejectedAll);
    expect(extractDocxParagraphTexts(rejectedAll)).toEqual(["FirstSecond"]);
    expect(rejectedAll).toContain('w:val="right"');
    expect(rejectedAll).toContain("<w:b/>");
    expect(rejectedAll).toContain("<w:i/>");
    expect(rejectedAll).not.toContain("<w:ins");

    const rejectedOne = applyTrackedChangeDecision(insMarkXml, "9", "reject");
    assertWellFormedXml(rejectedOne);
    expect(extractDocxParagraphTexts(rejectedOne)).toEqual(["FirstSecond"]);

    const acceptedAll = acceptAllTrackedChanges(insMarkXml);
    assertWellFormedXml(acceptedAll);
    expect(extractDocxParagraphTexts(acceptedAll)).toEqual(["First", "Second"]);
    expect(acceptedAll).toContain('w:val="right"');
    expect(acceptedAll).toContain("<w:b/>");
    expect(acceptedAll).toContain("<w:i/>");
    expect(acceptedAll).not.toContain("<w:ins");

    const acceptedOne = applyTrackedChangeDecision(insMarkXml, "9", "accept");
    assertWellFormedXml(acceptedOne);
    expect(extractDocxParagraphTexts(acceptedOne)).toEqual(["First", "Second"]);
    expect(acceptedOne).not.toContain("<w:ins");
  });

  it("merges chains of 3 paragraphs and preserves surviving paragraph properties & pending changes", () => {
    const chain = DOC_WRAP(
      '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="A"/></w:rPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:rPr><w:del w:id="2" w:author="A"/></w:rPr></w:pPr><w:r><w:t>Two</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>Three</w:t></w:r></w:p>',
    );
    const partial = applyTrackedChangeDecision(chain, "1", "accept");
    assertWellFormedXml(partial);
    expect(extractDocxParagraphTexts(partial)).toEqual(["OneTwo", "Three"]);
    expect(partial).toContain('w:id="2"');

    const full = acceptAllTrackedChanges(chain);
    assertWellFormedXml(full);
    expect(extractDocxParagraphTexts(full)).toEqual(["OneTwoThree"]);
    expect(full).toContain('w:val="both"');
    expect(parseDocxTrackedChanges(full)).toHaveLength(0);
  });

  it("does not merge a paragraph across a sibling table", () => {
    const acrossTbl = DOC_WRAP(
      '<w:p><w:pPr><w:rPr><w:del w:id="3" w:author="A"/></w:rPr></w:pPr><w:r><w:t>Before</w:t></w:r></w:p>' +
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
        "<w:p><w:r><w:t>After</w:t></w:r></w:p>",
    );
    const out = acceptAllTrackedChanges(acrossTbl);
    assertWellFormedXml(out);
    expect(extractDocxParagraphTexts(out)).toEqual(["Before", "Cell", "After"]);
    expect(out).not.toContain("<w:del");
  });
});

describe("Phase 99-2 — #1469 empty paragraph and table row removal", () => {
  it("removes empty paragraphs on accepted full deletion and rejected full insertion", () => {
    const xml = DOC_WRAP(
      "<w:p><w:r><w:t>Keep1</w:t></w:r></w:p>" +
        '<w:p><w:del w:id="1" w:author="A"><w:r><w:delText>DeletedPara</w:delText></w:r></w:del></w:p>' +
        '<w:p><w:pPr><w:rPr><w:del w:id="2" w:author="A"/></w:rPr></w:pPr>' +
        '<w:del w:id="3" w:author="A"><w:r><w:delText>DeletedWithMark</w:delText></w:r></w:del></w:p>' +
        "<w:p/>" +
        "<w:p><w:r><w:t>Keep2</w:t></w:r></w:p>",
    );
    const accepted = acceptAllTrackedChanges(xml);
    assertWellFormedXml(accepted);
    // Intentional blank <w:p/> is preserved; tracked-change-emptied paragraphs are removed.
    expect(extractDocxParagraphTexts(accepted)).toEqual(["Keep1", "", "Keep2"]);

    const insXml = DOC_WRAP(
      "<w:p><w:r><w:t>Keep1</w:t></w:r></w:p>" +
        '<w:p><w:ins w:id="10" w:author="B"><w:r><w:t>InsertedPara</w:t></w:r></w:ins></w:p>' +
        '<w:p><w:pPr><w:rPr><w:ins w:id="11" w:author="B"/></w:rPr></w:pPr>' +
        '<w:ins w:id="12" w:author="B"><w:r><w:t>InsertedWithMark</w:t></w:r></w:ins></w:p>' +
        "<w:p><w:r><w:t>Keep2</w:t></w:r></w:p>",
    );
    const rejected = rejectAllTrackedChanges(insXml);
    assertWellFormedXml(rejected);
    expect(extractDocxParagraphTexts(rejected)).toEqual(["Keep1", "Keep2"]);
  });

  it("removes table rows on accepted w:trPr/w:del and rejected w:trPr/w:ins, keeping opposite", () => {
    const delRowXml = DOC_WRAP(
      "<w:tbl><w:tblPr/><w:tblGrid/>" +
        "<w:tr><w:tc><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:tc></w:tr>" +
        '<w:tr><w:trPr><w:del w:id="20" w:author="A"/></w:trPr>' +
        '<w:tc><w:p><w:del w:id="21" w:author="A"><w:r><w:delText>OldRow</w:delText></w:r></w:del></w:p></w:tc></w:tr>' +
        "</w:tbl>",
    );
    const accepted = acceptAllTrackedChanges(delRowXml);
    assertWellFormedXml(accepted);
    expect(accepted.match(/<w:tr[\s>]/g)?.length).toBe(1);
    expect(extractDocxParagraphTexts(accepted)).toEqual(["Header"]);
    expect(accepted).toContain("<w:tblPr/>");

    const singleAccept = applyTrackedChangeDecision(delRowXml, "20", "accept");
    assertWellFormedXml(singleAccept);
    expect(singleAccept.match(/<w:tr[\s>]/g)?.length).toBe(1);

    const rejected = rejectAllTrackedChanges(delRowXml);
    assertWellFormedXml(rejected);
    expect(rejected.match(/<w:tr[\s>]/g)?.length).toBe(2);
    expect(extractDocxParagraphTexts(rejected)).toEqual(["Header", "OldRow"]);
    expect(rejected).not.toContain("<w:del");

    const insRowXml = DOC_WRAP(
      "<w:tbl><w:tblPr/>" +
        '<w:tr><w:trPr><w:ins w:id="30" w:author="B"/></w:trPr>' +
        '<w:tc><w:p><w:ins w:id="31" w:author="B"><w:r><w:t>NewRow</w:t></w:r></w:ins></w:p></w:tc></w:tr>' +
        "<w:tr><w:tc><w:p><w:r><w:t>KeepRow</w:t></w:r></w:p></w:tc></w:tr>" +
        "</w:tbl>",
    );
    const rejIns = rejectAllTrackedChanges(insRowXml);
    assertWellFormedXml(rejIns);
    expect(rejIns.match(/<w:tr[\s>]/g)?.length).toBe(1);
    expect(extractDocxParagraphTexts(rejIns)).toEqual(["KeepRow"]);

    const accIns = acceptAllTrackedChanges(insRowXml);
    assertWellFormedXml(accIns);
    expect(accIns.match(/<w:tr[\s>]/g)?.length).toBe(2);
    expect(extractDocxParagraphTexts(accIns)).toEqual(["NewRow", "KeepRow"]);
  });

  it("produces valid OOXML when a table loses all rows or a cell loses all paragraphs", () => {
    const allRowsDeleted = DOC_WRAP(
      "<w:tbl><w:tblPr/>" +
        '<w:tr><w:trPr><w:del w:id="40" w:author="A"/></w:trPr>' +
        "<w:tc><w:p><w:r><w:t>OnlyRow</w:t></w:r></w:p></w:tc></w:tr>" +
        "</w:tbl><w:sectPr/>",
    );
    const noTbl = acceptAllTrackedChanges(allRowsDeleted);
    assertWellFormedXml(noTbl);
    expect(noTbl).not.toContain("<w:tbl");
    expect(noTbl).toContain("<w:p/>");
    expect(noTbl.indexOf("<w:p/>")).toBeLessThan(noTbl.indexOf("<w:sectPr/>"));

    const emptyCellXml = DOC_WRAP(
      "<w:tbl><w:tr><w:tc><w:tcPr/>" +
        '<w:p><w:del w:id="50" w:author="A"><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p>' +
        "</w:tc></w:tr></w:tbl>",
    );
    const validCell = acceptAllTrackedChanges(emptyCellXml);
    assertWellFormedXml(validCell);
    expect(validCell).toContain("<w:tc><w:tcPr/><w:p/></w:tc>");
    expect(validCell).not.toContain("Gone");
  });

  it("preserves single remaining paragraph when the entire body paragraph is deleted", () => {
    const single = DOC_WRAP(
      '<w:p><w:del w:id="60" w:author="A"><w:r><w:delText>Everything</w:delText></w:r></w:del></w:p><w:sectPr/>',
    );
    const out = acceptAllTrackedChanges(single);
    assertWellFormedXml(out);
    expect(out).not.toContain("Everything");
    expect(out).toContain("<w:p/>");
    expect(out.indexOf("<w:p/>")).toBeLessThan(out.indexOf("<w:sectPr/>"));
  });
});

describe("Phase 99-2 — #1396 DOCX comment ID validation & attribute escaping", () => {
  it("accepts canonical non-negative 32-bit integer comment IDs and rejects invalid IDs with VellumError", () => {
    expect(assertValidDocxCommentId("0")).toBe("0");
    expect(assertValidDocxCommentId("42")).toBe("42");
    expect(assertValidDocxCommentId("2147483647")).toBe("2147483647");

    const invalidIds = [
      "",
      "-1",
      "+1",
      "01",
      "1.5",
      "abc",
      "1 2",
      '1"/><w:x a="',
      "1' onclick='x",
      "2147483648",
      "99999999999999999999",
    ];
    for (const badId of invalidIds) {
      expect(() => assertValidDocxCommentId(badId)).toThrowError(VellumError);
      try {
        assertValidDocxCommentId(badId);
      } catch (err) {
        expect(err).toBeInstanceOf(VellumError);
        expect((err as VellumError).code).toBe("ANNOTATION_FAILED");
      }
      expect(() =>
        addDocxComment(null, {
          id: badId,
          author: "SynthAuthor",
          date: "2026-01-01T00:00:00Z",
          text: "Invalid ID comment",
        }),
      ).toThrowError(VellumError);
    }
  });

  it("refuses to repackage invalid/malformed commentsXml without mutating archive bytes", async () => {
    const docXml = DOC_WRAP("<w:p><w:r><w:t>Body text</w:t></w:r></w:p>");
    const original = makeMinimalDocx(docXml);
    const snapshot = new Uint8Array(original);

    const badPayloads = [
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="bad" w:author="A" w:date="2026-01-01T00:00:00Z"><w:p><w:r><w:t>x</w:t></w:r></w:p></w:comment></w:comments>',
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="-5" w:author="A" w:date="2026-01-01T00:00:00Z"><w:p/></w:comment></w:comments>',
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1&quot; evil=&quot;1" w:author="A" w:date="2026-01-01T00:00:00Z"><w:p/></w:comment></w:comments>',
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="A"><w:p/></w:comment><w:comment w:id="injected"/></w:comments>',
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="A"><w:p/></w:comments>',
    ];

    for (const payload of badPayloads) {
      await expect(repackageDocxReview(original, { commentsXml: payload })).rejects.toThrowError(
        VellumError,
      );
      expect(original).toEqual(snapshot);
    }

    const fakeFiles = [{ name: "word/document.xml", data: enc(docXml) }];
    expect(() => ensureDocxCommentsRegistered(fakeFiles, ['0"/><evil/>'])).toThrowError(
      VellumError,
    );
    expect(dec(fakeFiles[0]?.data ?? new Uint8Array())).toBe(docXml);
  });

  it("escapes all XML attribute values and roundtrips body + comments accurately on reopen", async () => {
    const docXml = DOC_WRAP("<w:p><w:r><w:t>Clause &amp; Terms</w:t></w:r></w:p>");
    const original = makeMinimalDocx(docXml);

    const added = addDocxComment(null, {
      id: "0",
      author: 'Kim "Review" <Legal> & Co',
      initials: "K&L",
      date: '2026-03-01T09:00:00Z" x="1',
      text: "Check <section> & 'amount' \"$100\"",
      resolved: true,
    });
    assertWellFormedXml(added.xml);
    expect(added.xml).toContain('w:author="Kim &quot;Review&quot; &lt;Legal&gt; &amp; Co"');
    expect(added.xml).toContain('w:initials="K&amp;L"');
    expect(added.xml).toContain('w:date="2026-03-01T09:00:00Z&quot; x=&quot;1"');
    expect(added.xml).toContain('w:done="1"');

    const saved = await repackageDocxReview(original, {
      documentXml: docXml,
      commentsXml: added.xml,
    });
    const reopened = await readDocxReviewXml(saved);
    assertWellFormedXml(reopened.documentXml);
    assertWellFormedXml(reopened.commentsXml ?? "");
    expect(extractDocxParagraphTexts(reopened.documentXml)).toEqual(["Clause & Terms"]);
    expect(reopened.documentXml).toContain('commentReference w:id="0"');

    const parsedComments = parseDocxComments(reopened.commentsXml ?? "");
    expect(parsedComments).toEqual([
      {
        id: "0",
        author: 'Kim "Review" <Legal> & Co',
        initials: "K&L",
        date: '2026-03-01T09:00:00Z" x="1',
        text: "Check <section> & 'amount' \"$100\"",
        resolved: true,
      },
    ]);

    const adapter = new DocxDocumentAdapter();
    await adapter.load(
      {
        bytes: saved,
        fileName: "review-roundtrip.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    const pageText = (await adapter.getPageText(0)).fullText;
    expect(pageText).toContain("Clause & Terms");
    const annots = await adapter.listAnnotations();
    expect(annots).toHaveLength(1);
    expect(annots[0]?.author).toBe('Kim "Review" <Legal> & Co');
  });
});
