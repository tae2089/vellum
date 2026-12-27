import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip, extractDocxParagraphTexts } from "../src/adapters/docx/docx-serializer.js";
import {
  renderDocxTemplate,
  renderDocxTemplateWithReport,
  renderDocxTemplateXml,
  renderDocxTemplateXmlWithReport,
  validateDocxTemplate,
} from "../src/adapters/docx/docx-template.js";
import { findNextTableRow } from "../src/adapters/docx/docx-template-blocks.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";
import { assertWellFormedXml } from "../src/xfa-xml-scan.js";

const enc = (s: string) => new TextEncoder().encode(s);

function buildTemplateDocx(
  documentXml: string,
  extras: ReadonlyArray<{ name: string; xml: string }> = [],
): Uint8Array {
  return buildStoredZip([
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
    ...extras.map((e) => ({ name: e.name, data: enc(e.xml) })),
  ]);
}

async function readPartXml(docx: Uint8Array, partName: string): Promise<string> {
  const entry = listZipEntries(docx).find((e) => e.name === partName);
  expect(entry).toBeDefined();
  return readZipEntryText(docx, entry as NonNullable<typeof entry>);
}

function extractTables(xml: string): string[] {
  return xml.match(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g) ?? [];
}

function extractRows(tableXml: string): string[] {
  const rows: string[] = [];
  let cursor = 0;
  while (cursor < tableXml.length) {
    const row = findNextTableRow(tableXml, cursor);
    if (!row) break;
    rows.push(tableXml.slice(row.start, row.end));
    cursor = row.end;
  }
  return rows;
}

describe("Phase 99-1 — #1351 nested table loops & no double-substitution", () => {
  it("expands inner table rows using each outer group scope in a real DOCX roundtrip", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>{{#each groups}}</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>{{name}}</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{#each items}}{{name}}{{/each}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "<w:p><w:r><w:t>{{/each}}</w:t></w:r></w:p>" +
      "</w:body></w:document>";

    const out = await renderDocxTemplate(buildTemplateDocx(docXml), {
      groups: [
        { name: "A", items: [{ name: "one" }] },
        { name: "B", items: [{ name: "two" }] },
      ],
    });
    const outXml = await readPartXml(out, "word/document.xml");
    assertWellFormedXml(outXml);

    const tables = extractTables(outXml);
    expect(tables).toHaveLength(2);
    expect(extractRows(tables[0] ?? "")).toHaveLength(1);
    expect(extractRows(tables[1] ?? "")).toHaveLength(1);
    expect(extractDocxParagraphTexts(tables[0] ?? "")).toEqual(["one"]);
    expect(extractDocxParagraphTexts(tables[1] ?? "")).toEqual(["two"]);
    expect(outXml).not.toContain("{{#each");
  });

  it("never re-substitutes already-substituted {{...}} values inside table rows", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>{{#each rows}}{{v}}{{/each}}</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{#each rows}}{{v}}{{/each}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "</w:body></w:document>";

    const res = await renderDocxTemplateWithReport(buildTemplateDocx(docXml), {
      label: "ROOT",
      rows: [{ v: "{{label}}" }, { v: "{{name}}" }],
    });
    const outXml = await readPartXml(res.bytes, "word/document.xml");
    assertWellFormedXml(outXml);

    const tables = extractTables(outXml);
    expect(tables).toHaveLength(1);
    expect(extractRows(tables[0] ?? "")).toHaveLength(2);
    expect(extractDocxParagraphTexts(tables[0] ?? "")).toEqual(["{{label}}", "{{name}}"]);
    expect(outXml).not.toContain("ROOT");
    expect(res.unfilled).toHaveLength(0);
    expect(res.warnings).toHaveLength(0);
  });

  it("uses inner group scope over shadowed root list and supports nested tables inside cells", () => {
    const xml =
      "<w:document><w:body>" +
      "<w:tbl><w:tr><w:tc>" +
      "<w:p><w:r><w:t>{{#each groups}}{{name}}</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{#each items}}{{name}} ({{cost}}){{/each}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "<w:p><w:r><w:t>{{/each}}</w:t></w:r></w:p>" +
      "</w:tc></w:tr></w:tbl></w:body></w:document>";

    const out = renderDocxTemplateXml(xml, {
      items: [{ name: "ROOT_WRONG", cost: "$0" }],
      groups: [
        { name: "G1", items: [{ name: "X1", cost: "$&100" }] },
        {
          name: "G2",
          items: [
            { name: "Y1", cost: "$$50" },
            { name: "Y2", cost: "$'25" },
          ],
        },
      ],
    });
    assertWellFormedXml(out);
    expect(out).not.toContain("ROOT_WRONG");
    expect(out).toContain("X1 ($&amp;100)");
    expect(out).toContain("Y1 ($$50)");
    expect(out).toContain("Y2 ($&apos;25)");
    const outerRows = extractRows(out);
    expect(outerRows).toHaveLength(2);
    expect(extractRows(extractTables(outerRows[0] ?? "")[0] ?? "")).toHaveLength(1);
    expect(extractRows(extractTables(outerRows[1] ?? "")[0] ?? "")).toHaveLength(2);
  });

  it("supports multi-row outer #each blocks and sibling #each loops in separate cells", () => {
    const multiRow =
      "<w:tbl>" +
      "<w:p><w:r><w:t>{{#each groups}}</w:t></w:r></w:p>" +
      "<w:tr><w:tc><w:p><w:r><w:t>{{name}}</w:t></w:r></w:p></w:tc></w:tr>" +
      "<w:tr><w:tc><w:p><w:r><w:t>{{note}}</w:t></w:r></w:p></w:tc></w:tr>" +
      "<w:p><w:r><w:t>{{/each}}</w:t></w:r></w:p>" +
      "</w:tbl>";
    const outMulti = renderDocxTemplateXml(multiRow, {
      groups: [
        { name: "A", note: "첫째" },
        { name: "B", note: "둘째" },
      ],
    });
    assertWellFormedXml(outMulti);
    expect(extractRows(outMulti)).toHaveLength(4);
    expect(extractDocxParagraphTexts(outMulti).filter(Boolean)).toEqual(["A", "첫째", "B", "둘째"]);

    const siblingLoops =
      "<w:tbl><w:tr>" +
      "<w:tc><w:p><w:r><w:t>{{#each left}}{{this}},{{/each}}</w:t></w:r></w:p></w:tc>" +
      "<w:tc><w:p><w:r><w:t>{{#each right}}{{this}};{{/each}}</w:t></w:r></w:p></w:tc>" +
      "</w:tr></w:tbl>";
    const outSib = renderDocxTemplateXml(siblingLoops, {
      left: ["1", "2"],
      right: ["a", "b", "c"],
    });
    assertWellFormedXml(outSib);
    expect(extractRows(outSib)).toHaveLength(1);
    expect(extractDocxParagraphTexts(outSib)).toEqual(["1,2,", "a;b;c;"]);
  });
});

describe("Phase 99-1 — #1449 Korean department/item nested table loops", () => {
  it("generates distinct row counts per department including zero-item department", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>{{#each 부서}}</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>{{이름}}</w:t></w:r></w:p>" +
      "<w:tbl>" +
      "<w:tr><w:tc><w:p><w:r><w:t>품목</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>수량</w:t></w:r></w:p></w:tc></w:tr>" +
      "<w:tr><w:tc><w:p><w:r><w:t>{{#each 품목}}{{명칭}}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>{{수량}}{{/each}}</w:t></w:r></w:p></w:tc></w:tr>" +
      "</w:tbl>" +
      "<w:p><w:r><w:t>{{/each}}</w:t></w:r></w:p>" +
      "</w:body></w:document>";

    const koreanData = JSON.parse(`{
      "부서": [
        {
          "이름": "영업",
          "품목": [
            { "명칭": "계약서 바인더", "수량": 10 },
            { "명칭": "명함 세트", "수량": 5 }
          ]
        },
        {
          "이름": "개발",
          "품목": [
            { "명칭": "테스트 보드", "수량": 3 },
            { "명칭": "모니터 암", "수량": 2 },
            { "명칭": "키보드", "수량": 4 },
            { "명칭": "도킹 스테이션", "수량": 1 }
          ]
        },
        {
          "이름": "기획",
          "품목": []
        }
      ]
    }`);
    const res = await renderDocxTemplateWithReport(buildTemplateDocx(docXml), koreanData);
    const outXml = await readPartXml(res.bytes, "word/document.xml");
    assertWellFormedXml(outXml);

    const tables = extractTables(outXml);
    expect(tables).toHaveLength(3);
    expect(extractRows(tables[0] ?? "")).toHaveLength(3); // header + 2
    expect(extractRows(tables[1] ?? "")).toHaveLength(5); // header + 4
    expect(extractRows(tables[2] ?? "")).toHaveLength(1); // header + 0
    expect(extractDocxParagraphTexts(tables[0] ?? "")).toContain("계약서 바인더");
    expect(extractDocxParagraphTexts(tables[1] ?? "")).toContain("도킹 스테이션");
    expect(res.unfilled).toHaveLength(0);

    const adapter = new DocxDocumentAdapter();
    await adapter.load(
      {
        bytes: res.bytes,
        fileName: "dept-items.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    expect((await adapter.search("모니터 암")).matches.length).toBeGreaterThanOrEqual(1);
    expect((await adapter.search("계약서 바인더")).matches.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Phase 99-1 — #1471 w:br line breaks, padded tags & unfilled reporting", () => {
  it("converts LF, CRLF, CR and blank lines inside <w:t> values into sibling <w:br/> elements", () => {
    const xml =
      "<w:document><w:body>" +
      "<w:p><w:r><w:t>주소: {{주소}}</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>{{#if show}}{{메모}}{{/if}}</w:t></w:r></w:p>" +
      "</w:body></w:document>";

    const addressData = JSON.parse(
      '{"주소":"서울특별시 강남구\\r\\n테헤란로 123\\n  5층  \\r\\n\\n테스트 빌딩","show":true,"메모":"첫째 줄\\n둘째 줄"}',
    );
    const out = renderDocxTemplateXml(xml, addressData);
    assertWellFormedXml(out);
    expect(out).toContain(
      '<w:t>주소: 서울특별시 강남구</w:t><w:br/><w:t>테헤란로 123</w:t><w:br/><w:t xml:space="preserve">  5층  </w:t><w:br/><w:br/><w:t>테스트 빌딩</w:t>',
    );
    expect(out).toContain("<w:t>첫째 줄</w:t><w:br/><w:t>둘째 줄</w:t>");
    expect(out).not.toMatch(/<w:t[^>]*>[^<]*[\r\n][^<]*<\/w:t>/);
    expect(extractDocxParagraphTexts(out)).toEqual([
      "주소: 서울특별시 강남구\n테헤란로 123\n  5층  \n\n테스트 빌딩",
      "첫째 줄\n둘째 줄",
    ]);
  });

  it("allows leading/trailing whitespace inside mustache delimiters including split runs and validation", async () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>{{ </w:t></w:r><w:r><w:t>name</w:t></w:r><w:r><w:t> }}</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>{{ #if a }}활성{{ else }}비활성{{ /if }}</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{ #each items }}{{ title }}{{ /each }}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "</w:body></w:document>";

    const tpl = buildTemplateDocx(docXml);
    const val = await validateDocxTemplate(tpl, { a: true, items: [{ title: "항목1" }] }, [
      { id: "USER_NAME", path: "name" },
    ]);
    expect(val.valid).toBe(false);
    expect(val.missing[0]?.id).toBe("USER_NAME");

    const res = await renderDocxTemplateWithReport(tpl, {
      name: "테스트 사용자",
      a: true,
      items: [{ title: "항목A" }, { title: "항목B" }],
    });
    const outXml = await readPartXml(res.bytes, "word/document.xml");
    assertWellFormedXml(outXml);
    expect(outXml).toContain("테스트 사용자");
    expect(outXml).toContain("활성");
    expect(outXml).not.toContain("비활성");
    expect(outXml).not.toContain("{{");
    expect(extractRows(outXml)).toHaveLength(2);
    expect(res.unfilled).toHaveLength(0);
  });

  it("reports unfilled placeholders and missing loops without leaking values or breaking default API", async () => {
    const bodyXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>{{present}}|{{zero}}|{{flag}}|{{empty}}|{{ missing }}|{{nullVal}}</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>{{#if off}}{{ignoredInBranch}}{{/if}}</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{{#each missingList}}{{x}}{{/each}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "</w:body></w:document>";
    const hdrXml =
      '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      "<w:p><w:r><w:t>{{ missing }}</w:t></w:r></w:p></w:hdr>";
    const tpl = buildTemplateDocx(bodyXml, [{ name: "word/header1.xml", xml: hdrXml }]);

    const data = {
      present: "SYNTH_SECRET_VALUE",
      zero: 0,
      flag: false,
      empty: "",
      nullVal: null,
      off: false,
    };

    const callbackItems: Array<{ path: string; kind: string; count: number }> = [];
    const callbackWarnings: string[] = [];
    const defaultBytes = await renderDocxTemplate(tpl, data, {
      onUnfilled: (items, warnings) => {
        callbackItems.push(...items);
        callbackWarnings.push(...warnings);
      },
    });
    expect(defaultBytes).toBeInstanceOf(Uint8Array);

    const xmlReport = renderDocxTemplateXmlWithReport(bodyXml, data, "body");
    expect(typeof xmlReport.xml).toBe("string");
    expect(xmlReport.unfilled).toEqual([
      { path: "missing", kind: "placeholder", count: 1, parts: ["body"] },
      { path: "nullVal", kind: "placeholder", count: 1, parts: ["body"] },
      { path: "missingList", kind: "each", count: 1, parts: ["body"] },
    ]);

    const archiveReport = await renderDocxTemplateWithReport(tpl, data);
    expect(archiveReport.unfilled).toEqual([
      { path: "missing", kind: "placeholder", count: 2, parts: ["body", "header"] },
      { path: "nullVal", kind: "placeholder", count: 1, parts: ["body"] },
      { path: "missingList", kind: "each", count: 1, parts: ["body"] },
    ]);
    expect(callbackItems).toEqual(archiveReport.unfilled);
    expect(callbackWarnings).toEqual(archiveReport.warnings);
    expect(JSON.stringify(archiveReport.unfilled)).not.toContain("SYNTH_SECRET_VALUE");
    expect(JSON.stringify(archiveReport.warnings)).not.toContain("SYNTH_SECRET_VALUE");
  });
});
