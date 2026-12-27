import { describe, expect, it } from "vitest";
import { acceptAllTrackedChanges, repackageDocxReview } from "../src/adapters/docx/docx-review.js";
import { buildStoredZip, type StoredZipFile } from "../src/adapters/docx/docx-serializer.js";
import {
  formatDocxShareReviewMessage,
  summarizeDocxReviewXml,
  summarizeDocxShareReview,
} from "../src/adapters/docx/docx-share-summary.js";
import {
  formatPptxSpeakerNotesMessage,
  inspectPptxNotesXml,
  summarizePptxSpeakerNotes,
} from "../src/adapters/pptx/pptx-share-summary.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import {
  formatXlsxFormulaReviewMessage,
  summarizeXlsxFormulaReview,
} from "../src/adapters/xlsx/xlsx-share-summary.js";

const enc = new TextEncoder();

function zipFiles(files: Array<[string, string]>): Uint8Array {
  const entries: StoredZipFile[] = files.map(([name, text]) => ({
    name,
    data: enc.encode(text),
  }));
  return buildStoredZip(entries);
}

function buildDocx(opts: {
  bodyInnerXml: string;
  commentsXml?: string;
  includeCommentsRel?: boolean;
  includeCommentsContentType?: boolean;
  extraFiles?: Array<[string, string]>;
}): Uint8Array {
  const ctComments = opts.includeCommentsContentType
    ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
    : "";
  const relComments = opts.includeCommentsRel
    ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    : "";
  const files: Array<[string, string]> = [
    [
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        ctComments +
        "</Types>",
    ],
    [
      "word/_rels/document.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        relComments +
        "</Relationships>",
    ],
    [
      "word/document.xml",
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${opts.bodyInnerXml}</w:body></w:document>`,
    ],
  ];
  if (opts.commentsXml !== undefined) {
    files.push(["word/comments.xml", opts.commentsXml]);
  }
  if (opts.extraFiles) files.push(...opts.extraFiles);
  return zipFiles(files);
}

function buildPptx(opts: {
  slides: Array<{
    num: number;
    title: string;
    hidden?: boolean;
    notesXml?: string;
    notesTarget?: string;
    brokenNotesRef?: boolean;
  }>;
  extraFiles?: Array<[string, string]>;
}): Uint8Array {
  const sldIds = opts.slides
    .map((_s, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
    .join("");
  const presRels = opts.slides
    .map(
      (s, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${s.num}.xml"/>`,
    )
    .join("");
  const files: Array<[string, string]> = [
    [
      "ppt/presentation.xml",
      `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`,
    ],
    [
      "ppt/_rels/presentation.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
    ],
  ];
  for (const s of opts.slides) {
    const showAttr = s.hidden ? ' show="0"' : "";
    files.push([
      `ppt/slides/slide${s.num}.xml`,
      `<p:sld${showAttr} xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
        `<p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>` +
        `<p:txBody><a:p><a:r><a:t>${s.title}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    ]);
    if (s.notesXml !== undefined || s.brokenNotesRef) {
      const target = s.notesTarget ?? `../notesSlides/notesSlide${s.num}.xml`;
      files.push([
        `ppt/slides/_rels/slide${s.num}.xml.rels`,
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="${target}"/>` +
          `</Relationships>`,
      ]);
      if (s.notesXml !== undefined) {
        files.push([`ppt/notesSlides/notesSlide${s.num}.xml`, s.notesXml]);
      }
    }
  }
  if (opts.extraFiles) files.push(...opts.extraFiles);
  return zipFiles(files);
}

function makeNotesXml(bodyText: string, includeSldNum = true): string {
  const numShape = includeSldNum
    ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Num"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp>`
    : "";
  return (
    `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Thumb"/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>` +
    `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Notes"/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${bodyText}</a:t></a:r></a:p></p:txBody></p:sp>` +
    numShape +
    `</p:spTree></p:cSld></p:notes>`
  );
}

function buildXlsx(opts: { sheetName: string; rowsXml: string; stylesXml?: string }): Uint8Array {
  const files: Array<[string, string]> = [
    [
      "xl/workbook.xml",
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="${opts.sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${opts.rowsXml}</sheetData></worksheet>`,
    ],
  ];
  if (opts.stylesXml) files.push(["xl/styles.xml", opts.stylesXml]);
  return zipFiles(files);
}

describe("Phase 98-1 #1127: DOCX pre-share review summary", () => {
  it("reports comment-only DOCX without leaking author, body, or comment text", async () => {
    const docx = buildDocx({
      bodyInnerXml: "<w:p><w:r><w:t>SECRET_BODY_ALPHA</w:t></w:r></w:p>",
      includeCommentsRel: true,
      includeCommentsContentType: true,
      commentsXml:
        '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:comment w:id="1" w:author="Alice Reviewer" w:initials="AR" w:date="2026-01-01T00:00:00Z">' +
        "<w:p><w:r><w:t>PRIVATE_COMMENT_ONE</w:t></w:r></w:p></w:comment>" +
        '<w:comment w:id="2" w:author="Bob Approver" w:done="1">' +
        "<w:p><w:r><w:t>PRIVATE_COMMENT_TWO</w:t></w:r></w:p></w:comment></w:comments>",
    });
    const before = docx.slice();
    const summary = await summarizeDocxShareReview(docx);

    expect(docx).toEqual(before);
    expect(summary.trackedChanges).toEqual({
      status: "verified",
      total: 0,
      insertions: 0,
      deletions: 0,
    });
    expect(summary.comments).toEqual({
      status: "verified",
      total: 2,
      resolved: 1,
      unresolved: 1,
    });
    expect(summary.hasRemainingItems).toBe(true);
    expect(summary.inspectionScope.inspectedParts).toEqual([
      "word/document.xml",
      "word/comments.xml",
    ]);
    expect(summary.inspectionScope.supportedElements).toEqual(["w:ins", "w:del", "w:comment"]);

    const serialized = JSON.stringify(summary);
    for (const secret of [
      "SECRET_BODY_ALPHA",
      "Alice Reviewer",
      "Bob Approver",
      "PRIVATE_COMMENT_ONE",
      "PRIVATE_COMMENT_TWO",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(formatDocxShareReviewMessage(summary, "ko")).toContain("댓글 2건");
    expect(formatDocxShareReviewMessage(summary, "en")).toContain("2 comment(s)");
  });

  it("handles tracked-changes + comments across pre-edit and saved copies without mutation", async () => {
    const docBody =
      '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="AuthorOne"/></w:rPr></w:pPr>' +
      '<w:ins w:id="2" w:author="AuthorTwo"><w:r><w:t>ADDED_SECRET</w:t></w:r>' +
      '<w:del w:id="3" w:author="AuthorThree"><w:r><w:delText>NESTED_DEL_SECRET</w:delText></w:r></w:del>' +
      "</w:ins></w:p>";
    const commentsXml =
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:comment w:id="10" w:author="ReviewerZ"><w:p><w:r><w:t>CONFIDENTIAL_NOTE</w:t></w:r></w:p></w:comment>' +
      "</w:comments>";
    const preEdit = buildDocx({
      bodyInnerXml: docBody,
      commentsXml,
      includeCommentsRel: true,
      includeCommentsContentType: true,
      extraFiles: [["word/commentsExtended.xml", "<w15:commentsEx/>"]],
    });

    const preCopy = preEdit.slice();
    const preSummary = await summarizeDocxShareReview(preEdit);
    expect(preEdit).toEqual(preCopy);
    expect(preSummary.trackedChanges).toEqual({
      status: "verified",
      total: 3,
      insertions: 2,
      deletions: 1,
    });
    expect(preSummary.comments).toEqual({
      status: "verified",
      total: 1,
      resolved: 0,
      unresolved: 1,
    });
    expect(preSummary.inspectionScope.hasUninspectedParts).toBe(true);
    expect(preSummary.inspectionScope.uninspectedParts).toEqual(["word/commentsExtended.xml"]);

    const preDocXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${docBody}</w:body></w:document>`;
    const acceptedDocXml = acceptAllTrackedChanges(preDocXml);
    const saved = await repackageDocxReview(preEdit, { documentXml: acceptedDocXml });
    const savedCopy = saved.slice();
    const savedSummary = await summarizeDocxShareReview(saved);
    expect(saved).toEqual(savedCopy);
    expect(preEdit).toEqual(preCopy);
    expect(savedSummary.trackedChanges).toEqual({
      status: "verified",
      total: 0,
      insertions: 0,
      deletions: 0,
    });
    expect(savedSummary.comments.total).toBe(1);
    expect(savedSummary.hasRemainingItems).toBe(true);

    const serialized = JSON.stringify(preSummary);
    for (const secret of [
      "AuthorOne",
      "AuthorTwo",
      "AuthorThree",
      "ADDED_SECRET",
      "NESTED_DEL_SECRET",
      "ReviewerZ",
      "CONFIDENTIAL_NOTE",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("reports clean DOCX as verified zeros and marks unverified states as null (never 0)", async () => {
    const clean = buildDocx({
      bodyInnerXml: "<w:p><w:r><w:t>Clean synthetic doc</w:t></w:r></w:p>",
    });
    const cleanSummary = await summarizeDocxShareReview(clean);
    expect(cleanSummary.trackedChanges.total).toBe(0);
    expect(cleanSummary.comments.total).toBe(0);
    expect(cleanSummary.hasRemainingItems).toBe(false);

    const corruptSummary = await summarizeDocxShareReview(new Uint8Array([1, 2, 3, 4]));
    expect(corruptSummary.trackedChanges.status).toBe("unverified");
    expect(corruptSummary.trackedChanges.total).toBeNull();
    expect(corruptSummary.comments.status).toBe("unverified");
    expect(corruptSummary.comments.total).toBeNull();
    expect(corruptSummary.hasRemainingItems).toBeNull();

    const malformed = summarizeDocxReviewXml({
      documentXml:
        '<w:document><w:body><w:p><w:ins w:id="1"><w:r><w:t>broken</w:t></w:r>' +
        '<w:commentReference w:id="7"/></w:p></w:body></w:document>',
      commentsXml: null,
    });
    expect(malformed.trackedChanges.status).toBe("unverified");
    expect(malformed.trackedChanges.total).toBeNull();
    expect(malformed.comments.status).toBe("unverified");
    expect(malformed.comments.total).toBeNull();
    expect(malformed.hasRemainingItems).toBeNull();
    expect(formatDocxShareReviewMessage(malformed, "ko")).toContain("확인 불가");
    expect(formatDocxShareReviewMessage(malformed, "en")).toContain("unverified");
  });
});

describe("Phase 98-1 #1128: PPTX pre-share speaker-notes summary", () => {
  it("counts real notes including hidden slides, excludes blanks/placeholders, and omits text/titles", async () => {
    const pptx = buildPptx({
      slides: [
        { num: 1, title: "SLIDE_TITLE_ONE", notesXml: makeNotesXml("SECRET_SPEAKER_NOTE_VISIBLE") },
        { num: 2, title: "SLIDE_TITLE_TWO", notesXml: makeNotesXml("   ") },
        {
          num: 3,
          title: "SLIDE_TITLE_THREE",
          notesXml: makeNotesXml("Click to add notes"),
        },
        {
          num: 4,
          title: "SLIDE_TITLE_FOUR",
          notesXml: makeNotesXml("노트를 추가하려면 클릭하십시오."),
        },
        {
          num: 5,
          title: "HIDDEN_SLIDE_TITLE_SECRET",
          hidden: true,
          notesXml: makeNotesXml("SECRET_SPEAKER_NOTE_HIDDEN"),
        },
        { num: 6, title: "HIDDEN_NO_NOTES", hidden: true },
      ],
    });
    const before = pptx.slice();
    const summary = await summarizePptxSpeakerNotes(pptx);

    expect(pptx).toEqual(before);
    expect(summary.status).toBe("verified");
    expect(summary.totalSlideCount).toBe(6);
    expect(summary.visibleSlideCount).toBe(4);
    expect(summary.hiddenSlideCount).toBe(2);
    expect(summary.slidesWithNotesCount).toBe(2);
    expect(summary.visibleSlidesWithNotesCount).toBe(1);
    expect(summary.hiddenSlidesWithNotesCount).toBe(1);
    expect(summary.hasSpeakerNotes).toBe(true);
    expect(summary.hiddenSlidesNotice.count).toBe(2);
    expect(summary.hiddenSlidesNotice.messages.ko).toContain("숨김 슬라이드: 2장");
    expect(summary.hiddenSlidesNotice.messages.en).toContain("Hidden slides: 2");

    expect(formatPptxSpeakerNotesMessage(summary, "ko")).toContain("발표자 노트: 2장 포함");
    expect(formatPptxSpeakerNotesMessage(summary, "en")).toContain("2 slide(s) contain notes");
    expect(formatPptxSpeakerNotesMessage(summary, "ko")).toContain("숨김 슬라이드 1장 포함");

    const serialized = JSON.stringify(summary);
    for (const secret of [
      "SLIDE_TITLE_ONE",
      "HIDDEN_SLIDE_TITLE_SECRET",
      "SECRET_SPEAKER_NOTE_VISIBLE",
      "SECRET_SPEAKER_NOTE_HIDDEN",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("distinguishes verified zero notes from unverified/partial slides and unlinked notes parts", async () => {
    const clean = buildPptx({
      slides: [
        { num: 1, title: "Clean Title", notesXml: makeNotesXml("Add speaker notes") },
        { num: 2, title: "Clean Hidden", hidden: true },
      ],
    });
    const cleanSummary = await summarizePptxSpeakerNotes(clean);
    expect(cleanSummary.status).toBe("verified");
    expect(cleanSummary.slidesWithNotesCount).toBe(0);
    expect(cleanSummary.hasSpeakerNotes).toBe(false);
    expect(formatPptxSpeakerNotesMessage(cleanSummary, "ko")).toContain("없음(0장)");
    expect(formatPptxSpeakerNotesMessage(cleanSummary, "en")).toContain("none (0 slide(s))");

    const partial = buildPptx({
      slides: [{ num: 1, title: "Broken Ref", brokenNotesRef: true }],
      extraFiles: [["ppt/notesSlides/notesSlide9.xml", makeNotesXml("ORPHAN_SECRET_NOTE", false)]],
    });
    const partialSummary = await summarizePptxSpeakerNotes(partial);
    expect(partialSummary.status).toBe("partial");
    expect(partialSummary.slidesWithNotesCount).toBeNull();
    expect(partialSummary.unverifiedSlideCount).toBe(1);
    expect(partialSummary.unlinkedNotesWithTextCount).toBe(1);
    expect(partialSummary.hasSpeakerNotes).toBe(true);

    const corrupt = await summarizePptxSpeakerNotes(new Uint8Array([9, 8, 7, 6]));
    expect(corrupt.status).toBe("unverified");
    expect(corrupt.slidesWithNotesCount).toBeNull();
    expect(corrupt.hasSpeakerNotes).toBeNull();
    expect(corrupt.hiddenSlidesNotice.count).toBeNull();
    expect(formatPptxSpeakerNotesMessage(corrupt, "ko")).toContain("확인 불가");
    expect(formatPptxSpeakerNotesMessage(corrupt, "en")).toContain("unverified");
    expect(inspectPptxNotesXml("<p:notes><p:cSld>")).toBe("unverified");
  });
});

describe("Phase 98-1 #1129: XLSX formula cached-result review summary", () => {
  it("treats numeric 0 and boolean FALSE as cached, avoids fabricating missing values, preserves numFmt, and leaks no secrets", async () => {
    const stylesXml =
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="$#,##0.00"/></numFmts>' +
      '<cellXfs count="3">' +
      '<xf numFmtId="0"/>' +
      '<xf numFmtId="164"/>' +
      '<xf numFmtId="10"/>' +
      "</cellXfs></styleSheet>";
    const rowsXml =
      '<row r="1">' +
      '<c r="A1" s="1"><f>SUM(Z1:Z2)</f><v>0</v></c>' +
      '<c r="B1" t="b"><f>1=0</f><v>0</v></c>' +
      '<c r="C1" s="2"><f>1/4</f><v>0.25</v></c>' +
      '<c r="D1" t="str"><f>"SECRET_STR"</f><v>SECRET_STR_VAL</v></c>' +
      "</row>" +
      '<row r="2">' +
      '<c r="A2" s="1"><f>SUM(Z3:Z4)</f></c>' +
      '<c r="B2" t="b"><f>2=3</f></c>' +
      '<c r="C2"><f>9+9</f><v>   </v></c>' +
      '<c r="D2"><f t="shared" si="0"/><v>0</v></c>' +
      "</row>" +
      '<row r="3">' +
      '<c r="A3" s="1"><v>0</v></c>' +
      '<c r="B3" t="b"><v>0</v></c>' +
      '<c r="C3"><v>42</v></c>' +
      '<c r="D3" s="1"/>' +
      "</row>";
    const xlsx = buildXlsx({ sheetName: "CONFIDENTIAL_SHEET_Q4", rowsXml, stylesXml });
    const wb = await parseXlsxArchive(xlsx, "synthetic.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet).toBeDefined();

    // Verify existing number formatting preserved and missing cached cells never invented placeholders.
    expect(sheet?.cells.get("0:0")?.value).toBe("$0.00");
    expect(sheet?.cells.get("0:1")?.value).toBe("FALSE");
    expect(sheet?.cells.get("0:2")?.value).toBe("25.00%");
    expect(sheet?.cells.get("1:0")?.value).toBe("");
    expect(sheet?.cells.get("1:1")?.value).toBe("");
    expect(sheet?.cells.get("1:2")?.value).toBe("");
    expect(sheet?.cells.get("2:0")?.value).toBe("$0.00");
    expect(sheet?.cells.get("2:1")?.value).toBe("FALSE");

    const summary = summarizeXlsxFormulaReview(wb);
    expect(summary.sheetCount).toBe(1);
    expect(summary.formulaCellCount).toBe(8);
    expect(summary.cachedFormulaCount).toBe(5);
    expect(summary.missingCachedFormulaCount).toBe(3);
    expect(summary.valueCellCount).toBe(3);
    expect(summary.emptyCellCount).toBe(1);
    expect(summary.usesCachedResults).toBe(true);
    expect(summary.hasMissingCachedResults).toBe(true);
    expect(summary.staleResultWarning).toBe(true);

    expect(formatXlsxFormulaReviewMessage(summary, "ko")).toContain(
      "최신 재계산을 보장하지 않습니다",
    );
    expect(formatXlsxFormulaReviewMessage(summary, "en")).toContain(
      "do not guarantee fresh recalculation",
    );

    const serialized = JSON.stringify(summary);
    for (const secret of [
      "CONFIDENTIAL_SHEET_Q4",
      "SUM(Z1:Z2)",
      "SUM(Z3:Z4)",
      "SECRET_STR",
      "SECRET_STR_VAL",
      "$0.00",
      "25.00%",
      "42",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("reports values-only workbook without stale warning and counts hidden-column formulas", async () => {
    const cleanXlsx = buildXlsx({
      sheetName: "PUBLIC_VALUES",
      rowsXml: '<row r="1"><c r="A1"><v>0</v></c><c r="B1" t="b"><v>0</v></c></row>',
    });
    const cleanWb = await parseXlsxArchive(cleanXlsx, "clean.xlsx");
    const cleanSummary = summarizeXlsxFormulaReview(cleanWb);
    expect(cleanSummary.formulaCellCount).toBe(0);
    expect(cleanSummary.valueCellCount).toBe(2);
    expect(cleanSummary.usesCachedResults).toBe(false);
    expect(cleanSummary.staleResultWarning).toBe(false);

    const hiddenColXlsx = zipFiles([
      [
        "xl/workbook.xml",
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="HIDDEN_FORMULA_SHEET" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ],
      [
        "xl/_rels/workbook.xml.rels",
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ],
      [
        "xl/worksheets/sheet1.xml",
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="2" max="2" hidden="1"/></cols><sheetData><row r="1"><c r="A1"><v>10</v></c><c r="B1"><f>A1*2</f><v>20</v></c></row></sheetData></worksheet>',
      ],
    ]);
    const hiddenWb = await parseXlsxArchive(hiddenColXlsx, "hidden.xlsx");
    const hiddenSummary = summarizeXlsxFormulaReview(hiddenWb);
    expect(hiddenSummary.formulaCellCount).toBe(1);
    expect(hiddenSummary.cachedFormulaCount).toBe(1);
    expect(hiddenSummary.valueCellCount).toBe(1);
    expect(JSON.stringify(hiddenSummary)).not.toContain("HIDDEN_FORMULA_SHEET");
    expect(JSON.stringify(hiddenSummary)).not.toContain("A1*2");
  });
});
