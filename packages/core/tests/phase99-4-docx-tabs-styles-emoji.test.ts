import { describe, expect, it } from "vitest";
import { estimateTextWidth } from "../src/adapters/docx/docx-metrics.js";
import { addDocxComment, parseDocxComments } from "../src/adapters/docx/docx-review.js";
import {
  applyDocxParagraphEdits,
  buildStoredZip,
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import { DOCX_MAX_STYLE_DEPTH, parseStylesWithDefaults } from "../src/adapters/docx/docx-styles.js";
import {
  type DocxTabLayoutMetrics,
  layoutTabbedParagraphLines,
} from "../src/adapters/docx/docx-tab-wrap.js";
import { renderDocxTemplate } from "../src/adapters/docx/docx-template.js";
import type { DocxRun, DocxRunStyle, DocxTabStop } from "../src/adapters/docx/docx-types.js";
import { escapeXml, sanitizeXmlText } from "../src/adapters/docx/docx-xml-utils.js";
import { listZipEntries, readZipEntryBytes } from "../src/adapters/office-zip.js";

const BASE_STYLE: DocxRunStyle = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 10,
  color: "#111827",
  highlight: null,
  fontFamily: "sans-serif",
};

function makeRun(text: string, style: DocxRunStyle = BASE_STYLE): DocxRun {
  return { text, style };
}

function buildTabCase(count: number, align: DocxTabStop["align"], multiRun = false) {
  const step = 40;
  const tabs: DocxTabStop[] = Array.from({ length: count }, (_, i) => ({
    posPt: (i + 1) * step,
    align,
  }));
  const runs: DocxRun[] = multiRun
    ? Array.from({ length: count }, (_, i) => makeRun(align === "decimal" ? `\t${i}.5` : `\tx`))
    : [
        makeRun(
          Array.from({ length: count }, (_, i) => (align === "decimal" ? `\t${i}.5` : `\tx`)).join(
            "",
          ),
        ),
      ];
  return { runs, tabs, width: (count + 2) * step };
}

describe("Phase 99-4 #1395: linear DOCX tab layout & alignment preservation", () => {
  it("scales scannedChars, visitedRuns, and tabStopChecks linearly across alignments", () => {
    for (const align of ["left", "center", "right", "decimal"] as const) {
      const m1: DocxTabLayoutMetrics = { scannedChars: 0, visitedRuns: 0, tabStopChecks: 0 };
      const m2: DocxTabLayoutMetrics = { scannedChars: 0, visitedRuns: 0, tabStopChecks: 0 };
      const c1 = buildTabCase(200, align, true);
      const c2 = buildTabCase(400, align, true);

      const out1 = layoutTabbedParagraphLines(
        c1.runs,
        c1.tabs,
        0,
        0,
        c1.width,
        c1.width,
        undefined,
        m1,
      );
      const out2 = layoutTabbedParagraphLines(
        c2.runs,
        c2.tabs,
        0,
        0,
        c2.width,
        c2.width,
        undefined,
        m2,
      );

      expect(out1).not.toBeNull();
      expect(out2).not.toBeNull();
      expect(m2.scannedChars / m1.scannedChars).toBeGreaterThan(1.9);
      expect(m2.scannedChars / m1.scannedChars).toBeLessThan(2.15);
      expect(m2.visitedRuns / m1.visitedRuns).toBeGreaterThan(1.9);
      expect(m2.visitedRuns / m1.visitedRuns).toBeLessThan(2.15);
      expect(m2.tabStopChecks / m1.tabStopChecks).toBeGreaterThan(1.9);
      expect(m2.tabStopChecks / m1.tabStopChecks).toBeLessThan(2.15);
    }

    // Single-run with hundreds of tabs must also scale linearly (no parts.slice().join()).
    const s1: DocxTabLayoutMetrics = { scannedChars: 0, visitedRuns: 0, tabStopChecks: 0 };
    const s2: DocxTabLayoutMetrics = { scannedChars: 0, visitedRuns: 0, tabStopChecks: 0 };
    const sc1 = buildTabCase(250, "right", false);
    const sc2 = buildTabCase(500, "right", false);
    layoutTabbedParagraphLines(sc1.runs, sc1.tabs, 0, 0, sc1.width, sc1.width, undefined, s1);
    layoutTabbedParagraphLines(sc2.runs, sc2.tabs, 0, 0, sc2.width, sc2.width, undefined, s2);
    expect(s2.scannedChars / s1.scannedChars).toBeGreaterThan(1.95);
    expect(s2.scannedChars / s1.scannedChars).toBeLessThan(2.05);
    expect(s2.tabStopChecks / s1.tabStopChecks).toBeGreaterThan(1.95);
    expect(s2.tabStopChecks / s1.tabStopChecks).toBeLessThan(2.05);
  });

  it("preserves left, center, right, decimal alignment, dot leader, and cross-run segments", () => {
    const runs: DocxRun[] = [makeRun("L\tLeft\tCtr\tRgt\t12"), makeRun(".34\tEnd")];
    const tabs: DocxTabStop[] = [
      { posPt: 100, align: "left", leader: "dot" },
      { posPt: 220, align: "center" },
      { posPt: 340, align: "right" },
      { posPt: 440, align: "decimal" },
      { posPt: 520, align: "left" },
    ];
    const lines = layoutTabbedParagraphLines(runs, [...tabs].reverse(), 0, 0, 600, 600);
    expect(lines).not.toBeNull();
    const placed = lines?.[0]?.runs ?? [];
    const find = (text: string) => placed.find((r) => r.text === text);

    const leftRun = find("Left");
    const ctrRun = find("Ctr");
    const rgtRun = find("Rgt");
    const decRun = find("12.34");
    const endRun = find("End");
    const leaderRun = placed.find((r) => /^\.+$/.test(r.text));

    expect(leaderRun).toBeDefined();
    expect(leftRun?.x).toBeCloseTo(100, 1);
    expect((ctrRun?.x ?? 0) + (ctrRun?.width ?? 0) / 2).toBeCloseTo(220, 1);
    expect((rgtRun?.x ?? 0) + (rgtRun?.width ?? 0)).toBeCloseTo(340, 1);
    const intW = estimateTextWidth("12", BASE_STYLE);
    expect((decRun?.x ?? 0) + intW).toBeCloseTo(440, 1);
    expect(endRun?.x).toBeCloseTo(520, 1);
  });

  it("handles trailing tab, consecutive tabs, and ignores dots after the next tab", () => {
    const runs = [makeRun("A\t\t42\t99.5")];
    const tabs: DocxTabStop[] = [
      { posPt: 60, align: "left" },
      { posPt: 140, align: "decimal" },
      { posPt: 260, align: "right" },
    ];
    const lines = layoutTabbedParagraphLines(runs, tabs, 0, 0, 400, 400);
    const placed = lines?.[0]?.runs ?? [];
    const r42 = placed.find((r) => r.text === "42");
    const w42 = estimateTextWidth("42", BASE_STYLE);
    expect((r42?.x ?? 0) + w42).toBeCloseTo(140, 1);
  });
});

describe("Phase 99-4 #1397: iterative DOCX style inheritance cap & cycle handling", () => {
  function wrapStylesXml(inner: string, defaultColor = "222222", defaultSz = 22): string {
    return (
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:docDefaults><w:rPrDefault><w:rPr>` +
      `<w:color w:val="${defaultColor}"/><w:sz w:val="${defaultSz}"/>` +
      `</w:rPr></w:rPrDefault></w:docDefaults>` +
      inner +
      `</w:styles>`
    );
  }

  it("preserves normal multi-level basedOn inheritance", () => {
    const xml = wrapStylesXml(`
      <w:style w:type="paragraph" w:styleId="Base">
        <w:rPr><w:rFonts w:ascii="Georgia"/><w:sz w:val="24"/><w:color w:val="111111"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Level1">
        <w:basedOn w:val="Base"/><w:rPr><w:b/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Level2">
        <w:basedOn w:val="Level1"/><w:rPr><w:i/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Leaf">
        <w:basedOn w:val="Level2"/><w:rPr><w:color w:val="CC0000"/></w:rPr>
      </w:style>
    `);
    const parsed = parseStylesWithDefaults(xml);
    expect(parsed.warnings).toBeUndefined();
    expect(parsed.styles.get("Leaf")).toMatchObject({
      fontFamily: "Georgia",
      fontSize: 12,
      bold: true,
      italic: true,
      color: "#cc0000",
    });
  });

  it("caps deep inheritance chains regardless of order, applies docDefaults, and emits warning", () => {
    const depth = DOCX_MAX_STYLE_DEPTH + 4;
    const defsAsc = Array.from({ length: depth + 1 }, (_, i) => {
      const parent = i > 0 ? `<w:basedOn w:val="S${i - 1}"/>` : "";
      const extra = i === 0 ? `<w:rPr><w:b/><w:color w:val="0055AA"/></w:rPr>` : "";
      return `<w:style w:type="paragraph" w:styleId="S${i}">${parent}${extra}</w:style>`;
    });
    const asc = parseStylesWithDefaults(wrapStylesXml(defsAsc.join("")));
    const desc = parseStylesWithDefaults(wrapStylesXml([...defsAsc].reverse().join("")));

    for (const parsed of [asc, desc]) {
      expect(parsed.styles.get(`S${DOCX_MAX_STYLE_DEPTH}`)?.bold).toBe(true);
      expect(parsed.styles.get(`S${DOCX_MAX_STYLE_DEPTH}`)?.color).toBe("#0055aa");
      // Beyond cap -> docDefaults applied and warning emitted.
      const over = parsed.styles.get(`S${DOCX_MAX_STYLE_DEPTH + 1}`);
      expect(over?.bold).toBeUndefined();
      expect(over?.color).toBe("#222222");
      expect(over?.fontSize).toBe(11);
      expect(parsed.warnings?.some((w) => w.includes("inheritance depth exceeded"))).toBe(true);
    }
  });

  it("handles huge inheritance chains iteratively without stack overflow", () => {
    const count = 2500;
    const blocks = Array.from({ length: count }, (_, i) =>
      i === 0
        ? `<w:style w:type="paragraph" w:styleId="H0"><w:rPr><w:b/></w:rPr></w:style>`
        : `<w:style w:type="paragraph" w:styleId="H${i}"><w:basedOn w:val="H${i - 1}"/></w:style>`,
    ).reverse();
    const warnings: string[] = [];
    const parsed = parseStylesWithDefaults(wrapStylesXml(blocks.join("")), { warnings });
    expect(parsed.styles.get(`H${count - 1}`)).toEqual(parsed.docDefaults);
    expect(warnings.some((w) => w.includes("inheritance depth exceeded"))).toBe(true);
  });

  it("breaks circular inheritance in a single pass with warning", () => {
    const xml = wrapStylesXml(`
      <w:style w:type="paragraph" w:styleId="A">
        <w:basedOn w:val="B"/><w:rPr><w:b/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="B">
        <w:basedOn w:val="A"/><w:rPr><w:i/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="C">
        <w:basedOn w:val="A"/><w:rPr><w:color w:val="00AA00"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Self">
        <w:basedOn w:val="Self"/><w:rPr><w:sz w:val="32"/></w:rPr>
      </w:style>
    `);
    const parsed = parseStylesWithDefaults(xml);
    expect(parsed.styles.get("A")).toMatchObject({ bold: true, color: "#222222" });
    expect(parsed.styles.get("B")).toMatchObject({ italic: true, color: "#222222" });
    expect(parsed.styles.get("C")).toMatchObject({ bold: true, color: "#00aa00" });
    expect(parsed.styles.get("Self")).toMatchObject({ fontSize: 16, color: "#222222" });
    expect(
      parsed.warnings?.filter((w) => w.includes("cycle detected")).length,
    ).toBeGreaterThanOrEqual(1);
  });
});

async function readDocXmlFromZip(zipBytes: Uint8Array): Promise<string> {
  const entry = listZipEntries(zipBytes).find((e) => e.name === "word/document.xml");
  expect(entry).toBeDefined();
  if (!entry) throw new Error("word/document.xml missing");
  return new TextDecoder("utf-8").decode(await readZipEntryBytes(zipBytes, entry));
}

describe("Phase 99-4 #1448: exclude w:tabs definitions from DOCX paragraph text", () => {
  it("extracts and replaces text accurately when w:pPr contains w:tabs", async () => {
    const docXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>` +
      `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>` +
      `<w:r><w:t>이름 김철수</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="5000"/></w:tabs>` +
      `<w:pPrChange w:id="1" w:author="Tester"><w:pPr><w:tabs><w:tab w:val="center" w:pos="2500"/></w:tabs></w:pPr></w:pPrChange></w:pPr>` +
      `<w:r><w:t>이름</w:t><w:tab/><w:t>김철수</w:t></w:r></w:p>` +
      `</w:body></w:document>`;

    expect(extractDocxParagraphTexts(docXml)).toEqual(["이름 김철수", "이름\t김철수"]);

    const updated = applyDocxParagraphEdits(docXml, [
      { index: 0, text: "이름 박영희" },
      { index: 1, text: "이름\t이영수" },
    ]);
    expect(extractDocxParagraphTexts(updated)).toEqual(["이름 박영희", "이름\t이영수"]);
    expect(updated).toContain('<w:tab w:val="left" w:pos="720"/>');
    expect(updated).toContain("<w:tab/>");
    expect(updated).toContain("<w:r><w:t>이름 박영희</w:t></w:r>");

    // Round-trip through stored DOCX ZIP repackaging.
    const encoder = new TextEncoder();
    const zipBytes = buildStoredZip([{ name: "word/document.xml", data: encoder.encode(docXml) }]);
    const repackaged = await repackageDocxZip(zipBytes, [{ index: 0, text: "이름 박영희" }]);
    const reloadedXml = await readDocXmlFromZip(repackaged);
    expect(extractDocxParagraphTexts(reloadedXml)[0]).toBe("이름 박영희");
  });
});

describe("Phase 99-4 #1516: preserve U+10000+ emoji & CJK extension ideographs in DOCX XML", () => {
  it("preserves valid surrogate pairs while stripping lone surrogates and control chars", () => {
    const valid = "좋아요 👍 𠮷野家 😀 👨‍👩‍👧‍👦 \u{10FFFF}";
    expect(sanitizeXmlText(valid)).toBe(valid);
    expect(escapeXml(valid)).toBe(valid);

    // Strips forbidden XML 1.0 control chars and noncharacters; converts \v to \n.
    expect(sanitizeXmlText("a\x00b\x01c\x08d\x0be\x0cf\x0eg\x1fh\ufffei\uffffj")).toBe(
      "abcd\nefghij",
    );
    // Preserves XML-allowed whitespace.
    expect(sanitizeXmlText("a\tb\nc\rd")).toBe("a\tb\nc\rd");
    // Strips lone high/low/reversed surrogates; keeps valid pair right after lone high.
    expect(sanitizeXmlText("x\uD83Dy\uDC4Dz")).toBe("xyz");
    expect(sanitizeXmlText("\uDC4D\uD83D")).toBe("");
    expect(sanitizeXmlText("\uD83D\uD83D\uDC4D")).toBe("👍");
  });

  it("preserves emoji and CJK extension chars in paragraph edits, templates, and comments", async () => {
    const encoder = new TextEncoder();

    // 1) Paragraph edit round-trip.
    const docXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body><w:p><w:r><w:t>초안</w:t></w:r></w:p></w:body></w:document>`;
    const editedZip = await repackageDocxZip(
      buildStoredZip([{ name: "word/document.xml", data: encoder.encode(docXml) }]),
      [{ index: 0, text: "좋아요 👍 𠮷野家" }],
    );
    const savedDocXml = await readDocXmlFromZip(editedZip);
    expect(extractDocxParagraphTexts(savedDocXml)).toEqual(["좋아요 👍 𠮷野家"]);

    // 2) Template substitution round-trip.
    const tplXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body><w:p><w:r><w:t>Hi {{name}}</w:t></w:r></w:p></w:body></w:document>`;
    const tplBytes = buildStoredZip([{ name: "word/document.xml", data: encoder.encode(tplXml) }]);
    const rendered = await renderDocxTemplate(tplBytes, { name: "𠮷田 😀" });
    const savedTplXml = await readDocXmlFromZip(rendered);
    expect(extractDocxParagraphTexts(savedTplXml)).toEqual(["Hi 𠮷田 😀"]);

    // 3) Comment author & body round-trip.
    const { xml: commentsXml, comment } = addDocxComment(null, {
      author: "𠮷田",
      date: "2026-01-01T00:00:00Z",
      text: "확인 👍",
    });
    expect(commentsXml).toContain('w:author="𠮷田"');
    expect(commentsXml).toContain("확인 👍");
    const parsedComments = parseDocxComments(commentsXml);
    expect(parsedComments[0]).toMatchObject({ author: comment.author, text: comment.text });
    expect(parsedComments[0]?.author).toBe("𠮷田");
    expect(parsedComments[0]?.text).toBe("확인 👍");
  });
});
