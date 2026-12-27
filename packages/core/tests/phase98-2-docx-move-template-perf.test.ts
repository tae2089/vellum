import { describe, expect, it } from "vitest";
import {
  createDocxNumberingState,
  parseNumbering,
  resolveDocxListMarker,
} from "../src/adapters/docx/docx-numbering.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import {
  acceptAllTrackedChanges,
  applyTrackedChangeDecision,
  findRemainingFormatChanges,
  parseDocxTrackedChanges,
  rejectAllTrackedChanges,
} from "../src/adapters/docx/docx-review.js";
import { createDocxRunBudget } from "../src/adapters/docx/docx-run-limits.js";
import { type ParagraphSegment, parseSingleRunBody } from "../src/adapters/docx/docx-run-parser.js";
import { buildStoredZip, extractDocxParagraphTexts } from "../src/adapters/docx/docx-serializer.js";
import {
  pickDocxTemplateData,
  renderDocxTemplate,
  validateDocxTemplate,
} from "../src/adapters/docx/docx-template.js";
import { DEFAULT_RUN_STYLE } from "../src/adapters/docx/docx-types.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";
import { assertWellFormedXml } from "../src/xfa-xml-scan.js";

const enc = (s: string) => new TextEncoder().encode(s);

function makeMinimalDocx(files: ReadonlyArray<{ name: string; content: string }>): Uint8Array {
  return buildStoredZip([
    {
      name: "[Content_Types].xml",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      data: enc(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    ...files.map((f) => ({ name: f.name, data: enc(f.content) })),
  ]);
}

describe("Phase 98-2 — #1157 DOCX move tracking & rPrChange", () => {
  const MOVE_DOC_XML =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    "<w:p>" +
    "<w:r><w:t>Start </w:t></w:r>" +
    '<w:moveFromRangeStart w:id="10" w:name="move_clause_1" w:author="Kim" w:date="2026-02-01T00:00:00Z"/>' +
    '<w:moveFrom w:id="11" w:author="Kim" w:date="2026-02-01T00:00:00Z"><w:r><w:t>MOVED_CLAUSE</w:t></w:r></w:moveFrom>' +
    '<w:moveFromRangeEnd w:id="10"/>' +
    "<w:r><w:t> middle </w:t></w:r>" +
    '<w:moveToRangeStart w:id="12" w:name="move_clause_1" w:author="Kim" w:date="2026-02-01T00:00:00Z"/>' +
    '<w:moveTo w:id="13" w:author="Kim" w:date="2026-02-01T00:00:00Z"><w:r><w:t>MOVED_CLAUSE</w:t></w:r></w:moveTo>' +
    '<w:moveToRangeEnd w:id="12"/>' +
    "<w:r><w:t> end</w:t></w:r>" +
    "</w:p></w:body></w:document>";

  it("lists w:moveFrom and w:moveTo as a single paired move change", () => {
    const changes = parseDocxTrackedChanges(MOVE_DOC_XML);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      type: "move",
      moveName: "move_clause_1",
      moveFromId: "11",
      moveToId: "13",
      author: "Kim",
      text: "MOVED_CLAUSE",
      status: "pending",
    });
  });

  it("accepts moves by keeping destination only and removing range markers", () => {
    const accepted = acceptAllTrackedChanges(MOVE_DOC_XML);
    assertWellFormedXml(accepted);
    expect(accepted).not.toContain("moveFrom");
    expect(accepted).not.toContain("moveTo");
    expect(accepted).not.toContain("RangeStart");
    expect(accepted).not.toContain("RangeEnd");
    expect(extractDocxParagraphTexts(accepted)).toEqual(["Start  middle MOVED_CLAUSE end"]);
  });

  it("rejects moves by keeping source only and removing range markers", () => {
    const rejected = rejectAllTrackedChanges(MOVE_DOC_XML);
    assertWellFormedXml(rejected);
    expect(rejected).not.toContain("moveFrom");
    expect(rejected).not.toContain("moveTo");
    expect(rejected).not.toContain("RangeStart");
    expect(rejected).not.toContain("RangeEnd");
    expect(extractDocxParagraphTexts(rejected)).toEqual(["Start MOVED_CLAUSE middle  end"]);
  });

  it("applies single-change decision to both sides of a move pair", () => {
    const byFromId = applyTrackedChangeDecision(MOVE_DOC_XML, "11", "accept");
    assertWellFormedXml(byFromId);
    expect(extractDocxParagraphTexts(byFromId)).toEqual(["Start  middle MOVED_CLAUSE end"]);
    expect(byFromId).not.toContain("moveFromRangeStart");
    expect(byFromId).not.toContain("moveToRangeEnd");

    const byToId = applyTrackedChangeDecision(MOVE_DOC_XML, "13", "reject");
    assertWellFormedXml(byToId);
    expect(extractDocxParagraphTexts(byToId)).toEqual(["Start MOVED_CLAUSE middle  end"]);
  });

  it("parses, accepts, rejects, and reports w:rPrChange formatting changes", () => {
    const fmtXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="21" w:author="Lee" w:date="2026-02-02T00:00:00Z">' +
      "<w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>Styled</w:t></w:r></w:p>" +
      "</w:body></w:document>";

    expect(findRemainingFormatChanges(fmtXml)).toHaveLength(1);
    const changes = parseDocxTrackedChanges(fmtXml);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      id: "21",
      type: "format",
      formatTag: "rPrChange",
      author: "Lee",
    });

    const accepted = acceptAllTrackedChanges(fmtXml);
    assertWellFormedXml(accepted);
    expect(accepted).toContain("<w:b/>");
    expect(accepted).not.toContain("rPrChange");
    expect(accepted).not.toContain("<w:i/>");
    expect(findRemainingFormatChanges(accepted)).toHaveLength(0);

    const rejected = rejectAllTrackedChanges(fmtXml);
    assertWellFormedXml(rejected);
    expect(rejected).toContain("<w:i/>");
    expect(rejected).not.toContain("<w:b/>");
    expect(rejected).not.toContain("rPrChange");
    expect(findRemainingFormatChanges(rejected)).toHaveLength(0);
  });
});

describe("Phase 98-2 — #1255 opt-in DOCX template required-input validation", () => {
  const TEMPLATE_FILES = [
    {
      name: "word/header1.xml",
      content:
        '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        "<w:p><w:r><w:t>{{header</w:t></w:r><w:r><w:t>Code}}</w:t></w:r></w:p></w:hdr>",
    },
    {
      name: "word/document.xml",
      content:
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        "<w:p><w:r><w:t>{{customer.name}} / {{amount}} / {{approved}}</w:t></w:r></w:p>" +
        "<w:p><w:r><w:t>{{#if showExtra}}{{extraSecretField}}{{else}}{{fallbackField}}{{/if}}</w:t></w:r></w:p>" +
        "<w:p><w:r><w:t>{{#each groups}}{{#each items}}{{sku}}={{qty}}{{/each}}{{/each}}</w:t></w:r></w:p>" +
        "</w:body></w:document>",
    },
    {
      name: "word/footer1.xml",
      content:
        '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        "<w:p><w:r><w:t>{{footerNote}}</w:t></w:r></w:p></w:ftr>",
    },
  ];

  const REQUIRED = [
    { id: "HDR_CODE", path: "headerCode" },
    { id: "CUST_NAME", path: "customer.name" },
    { id: "AMT", path: "amount" },
    { id: "APPROVED", path: "approved" },
    { id: "EXTRA", path: "extraSecretField" },
    { id: "FALLBACK", path: "fallbackField" },
    { id: "ITEM_SKU", path: "groups.items.sku" },
    { id: "ITEM_QTY", path: "groups.items.qty" },
    { id: "FTR_NOTE", path: "footerNote" },
  ];

  it("treats 0 and false as present, skips inactive branch, reports per-row missing without leaking raw values", async () => {
    const tpl = makeMinimalDocx(TEMPLATE_FILES);
    const rawHostData = {
      headerCode: "",
      customer: { name: "SYNTH_CLIENT_NAME" },
      amount: 0,
      approved: false,
      showExtra: false,
      extraSecretField: "",
      fallbackField: "SYNTH_FALLBACK",
      footerNote: "   ",
      internalToken: "DO_NOT_LEAK_TOKEN_99",
      groups: [
        {
          items: [
            { sku: "SKU-A1", qty: 0 },
            { sku: "", qty: 2 },
          ],
        },
        {
          items: [{ sku: "SKU-B1", qty: null }],
        },
      ],
    };
    const pickedBase = pickDocxTemplateData(rawHostData, {
      headerCode: true,
      customer: { name: true },
      amount: true,
      approved: true,
      showExtra: true,
      extraSecretField: true,
      fallbackField: true,
      footerNote: true,
    });
    const safeData = {
      ...(pickedBase as Record<string, unknown>),
      groups: rawHostData.groups,
    } as Parameters<typeof validateDocxTemplate>[1];
    expect(pickedBase).not.toHaveProperty("internalToken");

    const result = await validateDocxTemplate(tpl, safeData, REQUIRED);
    expect(result.valid).toBe(false);
    expect(result.totalMissingCount).toBe(4);
    expect(result.missing.find((m) => m.id === "EXTRA")).toBeUndefined();
    expect(result.missing.find((m) => m.id === "AMT")).toBeUndefined();
    expect(result.missing.find((m) => m.id === "APPROVED")).toBeUndefined();
    expect(result.missing.find((m) => m.id === "HDR_CODE")).toEqual({
      id: "HDR_CODE",
      missingCount: 1,
      parts: ["header"],
    });
    expect(result.missing.find((m) => m.id === "FTR_NOTE")).toEqual({
      id: "FTR_NOTE",
      missingCount: 1,
      parts: ["footer"],
    });
    expect(result.missing.find((m) => m.id === "ITEM_SKU")).toEqual({
      id: "ITEM_SKU",
      missingCount: 1,
      parts: ["body"],
      rowPaths: [[0, 1]],
    });
    expect(result.missing.find((m) => m.id === "ITEM_QTY")).toEqual({
      id: "ITEM_QTY",
      missingCount: 1,
      parts: ["body"],
      rowPaths: [[1, 0]],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SYNTH_CLIENT_NAME");
    expect(serialized).not.toContain("DO_NOT_LEAK_TOKEN_99");
    expect(serialized).not.toContain("SKU-A1");
    expect(serialized).not.toContain("headerCode");
  });

  it("blocks generation when requiredFields fail and preserves default API when omitted", async () => {
    const tpl = makeMinimalDocx(TEMPLATE_FILES);
    const partial = { customer: { name: "SYNTH" }, showExtra: false, groups: [] };

    await expect(
      renderDocxTemplate(tpl, partial, { requiredFields: REQUIRED, blockOnMissing: true }),
    ).rejects.toThrow(/DOCX template validation failed:.*HDR_CODE:1/);

    // Default API without options still generates without throwing
    const out = await renderDocxTemplate(tpl, partial);
    const docEntry = listZipEntries(out).find((e) => e.name === "word/document.xml");
    expect(docEntry).toBeDefined();
    const xml = await readZipEntryText(out, docEntry as NonNullable<typeof docEntry>);
    expect(xml).toContain("SYNTH");
  });
});

describe("Phase 98-2 — #1481 DOCX link sharing & run-count cap", () => {
  it("shares identical hyperlink references across multiple runs and preserves normal display", async () => {
    const sharedUrl = "https://example.org/shared-reference";
    const docx = makeMinimalDocx([
      {
        name: "word/_rels/document.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${sharedUrl}"/>` +
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${sharedUrl}"/>` +
          "</Relationships>",
      },
      {
        name: "word/document.xml",
        content:
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
          '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>First</w:t></w:r><w:r><w:t>Second</w:t></w:r></w:hyperlink>' +
          '<w:hyperlink r:id="rId2"><w:r><w:t>Third</w:t></w:r></w:hyperlink></w:p>' +
          "</w:body></w:document>",
      },
    ]);
    const parsed = await parseDocxArchive(docx, "links.docx");
    expect(parsed.warnings ?? []).toHaveLength(0);
    const para = parsed.blocks[0];
    expect(para?.kind).toBe("paragraph");
    if (para?.kind === "paragraph") {
      expect(para.runs.map((r) => r.text)).toEqual(["First", "Second", "Third"]);
      expect(para.runs[0]?.hyperlink).toBe(sharedUrl);
      expect(Object.is(para.runs[0]?.hyperlink, para.runs[2]?.hyperlink)).toBe(true);
    }

    const budget = createDocxRunBudget();
    const u1 = budget.internHyperlink(`${"https://example.org/"}doc`);
    const u2 = budget.internHyperlink("https://example.org/doc");
    expect(budget.linkPool.size).toBe(1);
    expect(budget.sharedLinkHits).toBe(1);
    expect(Object.is(u1, u2)).toBe(true);
  });

  it("caps hyperlink length and document-wide text run count with explicit warnings", async () => {
    const longUrl = `https://example.org/${"x".repeat(2500)}`;
    const docx = makeMinimalDocx([
      {
        name: "word/_rels/document.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${longUrl}"/>` +
          "</Relationships>",
      },
      {
        name: "word/document.xml",
        content:
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
          '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>LongLinkText</w:t></w:r></w:hyperlink></w:p>' +
          "</w:body></w:document>",
      },
    ]);
    const parsed = await parseDocxArchive(docx, "long-link.docx");
    expect(parsed.warnings?.some((w) => w.includes("maximum length"))).toBe(true);
    const para = parsed.blocks[0];
    if (para?.kind === "paragraph") {
      expect(para.runs[0]?.text).toBe("LongLinkText");
      expect(para.runs[0]?.hyperlink).toBeUndefined();
    }

    const warnings: string[] = [];
    const budget = createDocxRunBudget({ maxRuns: 2, warnings });
    const segments: ParagraphSegment[] = [];
    const getRuns = () => {
      if (segments.length === 0) segments.push({ kind: "runs", runs: [] });
      return (
        segments[0] as {
          kind: "runs";
          runs: import("../src/adapters/docx/docx-types.js").DocxRun[];
        }
      ).runs;
    };
    for (let i = 0; i < 5; i++) {
      parseSingleRunBody(
        `<w:t>R${i}</w:t>`,
        DEFAULT_RUN_STYLE,
        undefined,
        getRuns,
        segments,
        undefined,
        budget,
      );
    }
    expect(getRuns().map((r) => r.text)).toEqual(["R0", "R1"]);
    expect(budget.runsTruncated).toBe(true);
    expect(budget.droppedRuns).toBe(3);
    expect(warnings.some((w) => w.includes("text run limit"))).toBe(true);
  });
});

describe("Phase 98-2 — #1659 DOCX numbering linearization", () => {
  function runDistinctLists(listCount: number, itemsPerList: number) {
    const absXml = Array.from(
      { length: listCount },
      (_, i) =>
        `<w:abstractNum w:abstractNumId="${i + 1}">` +
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
        '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>' +
        "</w:abstractNum>",
    ).join("");
    const numXml = Array.from(
      { length: listCount },
      (_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i + 1}"/></w:num>`,
    ).join("");
    const numbering = parseNumbering(`<w:numbering>${absXml}${numXml}</w:numbering>`);
    const state = createDocxNumberingState();
    const markers: string[] = [];
    for (let i = 0; i < listCount; i++) {
      for (let j = 0; j < itemsPerList; j++) {
        const ilvl = j % 2;
        const pPr = `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${i + 1}"/></w:numPr>`;
        markers.push(resolveDocxListMarker(pPr, undefined, numbering, state) ?? "");
      }
    }
    return { markers, stats: state.stats };
  }

  it("scales reset work linearly when list and paragraph counts double (deterministic counter)", () => {
    const small = runDistinctLists(100, 4);
    const large = runDistinctLists(200, 4);
    expect(large.stats.resolutions).toBe(small.stats.resolutions * 2);
    const ratio = large.stats.resetSteps / Math.max(1, small.stats.resetSteps);
    expect(ratio).toBeGreaterThanOrEqual(1.9);
    expect(ratio).toBeLessThanOrEqual(2.1);
  });

  it("preserves multi-level numbering and restarted numbering (startOverride)", () => {
    const numXml =
      "<w:numbering>" +
      '<w:abstractNum w:abstractNumId="10">' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>' +
      "</w:abstractNum>" +
      '<w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>' +
      '<w:num w:numId="2"><w:abstractNumId w:val="10"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="10"/></w:lvlOverride></w:num>' +
      "</w:numbering>";
    const numbering = parseNumbering(numXml);
    const state = createDocxNumberingState();
    const m = (numId: number, ilvl: number) =>
      resolveDocxListMarker(
        `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`,
        undefined,
        numbering,
        state,
      );
    expect([m(1, 0), m(1, 1), m(1, 1), m(1, 0), m(1, 1)]).toEqual([
      "1.",
      "1.1",
      "1.2",
      "2.",
      "2.1",
    ]);
    expect([m(2, 0), m(2, 0)]).toEqual(["10.", "11."]);
  });
});
