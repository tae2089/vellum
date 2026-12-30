import { describe, expect, it } from "vitest";
import { afNumberFormat, afRangeValidate, afSimpleCalculate } from "../src/acroform-js.js";
import {
  MAX_ACROFORM_NUMBER_CHARS,
  parseAcroFormNumber,
  parseAcroFormNumberWithStats,
  toRequiredNumber,
} from "../src/acroform-sandbox.js";
import {
  EMAIL_WARNINGS,
  MAX_EMAIL_BODY_CHARS,
  MAX_MSG_PROPERTY_CHARS,
} from "../src/adapters/email-limits.js";
import {
  IFC_VALUE_TRUNCATED_WARNING,
  MAX_IFC_HEADER_VALUE_CHARS,
  MAX_IFC_PROPERTY_VALUE_CHARS,
  parseIfcStepDocument,
  parseIfcStepDocumentWithStats,
} from "../src/adapters/ifc-parser.js";
import {
  decodeStepStringLinear,
  extractIfcHeaderValueWithStats,
  extractPropertySingleValueWithStats,
} from "../src/adapters/ifc-text.js";
import {
  cleanMsgTextWithStats,
  detectMsgHtmlCharset,
  parseMsgBytes,
} from "../src/adapters/msg-parser.js";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import {
  evaluateCfNumericFormula,
  evaluateCfNumericFormulaWithStats,
  MAX_XLSX_CF_FORMULA_CHARS,
  XLSX_CF_FORMULA_TRUNCATED_WARNING,
} from "../src/adapters/xlsx/xlsx-cf-formula.js";
import { collectCfWarnings, parseSharedStrings } from "../src/adapters/xlsx/xlsx-cols.js";
import { stripPhoneticRuns } from "../src/adapters/xlsx/xlsx-format.js";
import { stripPhoneticRunsWithStats } from "../src/adapters/xlsx/xlsx-phonetic.js";
import { parseXlsxRichRuns } from "../src/adapters/xlsx/xlsx-rich-text.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

const ENC = new TextEncoder();

function encodeUtf16LeZ(str: string): Uint8Array {
  const out = new Uint8Array((str.length + 1) * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) v.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

/** Builds a valid minimal OLE2 CFBF v3 `.msg` container (512B sectors) using synthetic data only. */
function buildSyntheticMsg(
  streams: Array<{ name: string; data: Uint8Array; folder?: string }>,
): Uint8Array {
  const SECT = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const NOSTREAM = 0xffffffff;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const dirs = [
    {
      name: "Root Entry",
      type: 5,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: 1,
      startSector: ENDOFCHAIN,
      size: 0,
    },
  ];
  const fat: number[] = [];
  const sectors: Uint8Array[] = [];
  const alloc = (data: Uint8Array): number => {
    const start = sectors.length;
    const count = Math.max(1, Math.ceil(data.byteLength / SECT));
    for (let i = 0; i < count; i++) {
      const s = new Uint8Array(SECT);
      s.set(data.subarray(i * SECT, Math.min(data.byteLength, (i + 1) * SECT)), 0);
      sectors.push(s);
      fat.push(i + 1 < count ? start + i + 1 : ENDOFCHAIN);
    }
    return start;
  };
  const linkChain = (ids: number[]) => {
    for (let i = 0; i < ids.length - 1; i++) {
      const rec = dirs[ids[i] ?? 0];
      if (rec) rec.rightId = ids[i + 1] ?? NOSTREAM;
    }
  };
  const rootChildren: number[] = [];
  const folders = new Map<string, typeof streams>();
  for (const s of streams) {
    if (s.folder) {
      const list = folders.get(s.folder) ?? [];
      list.push(s);
      folders.set(s.folder, list);
      continue;
    }
    rootChildren.push(dirs.length);
    dirs.push({
      name: s.name,
      type: 2,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: NOSTREAM,
      startSector: alloc(s.data),
      size: s.data.byteLength,
    });
  }
  for (const [folderName, list] of folders.entries()) {
    const folderIdx = dirs.length;
    rootChildren.push(folderIdx);
    dirs.push({
      name: folderName,
      type: 1,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: folderIdx + 1,
      startSector: ENDOFCHAIN,
      size: 0,
    });
    const childIds: number[] = [];
    for (const s of list) {
      childIds.push(dirs.length);
      dirs.push({
        name: s.name,
        type: 2,
        leftId: NOSTREAM,
        rightId: NOSTREAM,
        childId: NOSTREAM,
        startSector: alloc(s.data),
        size: s.data.byteLength,
      });
    }
    linkChain(childIds);
  }
  linkChain(rootChildren);
  const dirBytes = new Uint8Array(Math.ceil((dirs.length * 128) / SECT) * SECT);
  const dv = new DataView(dirBytes.buffer);
  dirs.forEach((d, idx) => {
    const base = idx * 128;
    const nb = encodeUtf16LeZ(d.name);
    dirBytes.set(nb.subarray(0, 64), base);
    dv.setUint16(base + 64, Math.min(64, nb.byteLength), true);
    dirBytes[base + 66] = d.type;
    dirBytes[base + 67] = 1;
    dv.setUint32(base + 68, d.leftId, true);
    dv.setUint32(base + 72, d.rightId, true);
    dv.setUint32(base + 76, d.childId, true);
    dv.setUint32(base + 116, d.startSector, true);
    dv.setUint32(base + 120, d.size, true);
  });
  const dirStart = alloc(dirBytes);
  const fatCount = Math.max(1, Math.ceil((fat.length + Math.ceil(fat.length / 128)) / 128));
  const fatSectorIndices = Array.from({ length: fatCount }, () => {
    const idx = sectors.length;
    fat.push(FATSECT);
    sectors.push(new Uint8Array(SECT));
    return idx;
  });
  for (let f = 0; f < fatCount; f++) {
    const fv = new DataView((sectors[fatSectorIndices[f] ?? 0] ?? new Uint8Array(SECT)).buffer);
    for (let i = 0; i < 128; i++) fv.setUint32(i * 4, fat[f * 128 + i] ?? FREESECT, true);
  }
  const out = new Uint8Array((1 + sectors.length) * SECT);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  const hv = new DataView(out.buffer);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 3, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, fatCount, true);
  hv.setUint32(48, dirStart, true);
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, ENDOFCHAIN, true);
  hv.setUint32(68, ENDOFCHAIN, true);
  for (let i = 0; i < fatSectorIndices.length && i < 109; i++) {
    hv.setUint32(76 + i * 4, fatSectorIndices[i] ?? FREESECT, true);
  }
  for (let idx = 0; idx < sectors.length; idx++) {
    out.set(sectors[idx] ?? new Uint8Array(0), (1 + idx) * SECT);
  }
  return out;
}

function makeSheet(cells: Record<string, { value: string; num?: number }> = {}): XlsxSheet {
  const map = new Map();
  for (const [refKey, info] of Object.entries(cells)) {
    const [rStr, cStr] = refKey.split(":");
    const row = Number(rStr);
    const col = Number(cStr);
    map.set(refKey, {
      row,
      col,
      ref: `C${row + 1}`,
      value: info.value,
      rawType: "n" as const,
      ...(info.num !== undefined ? { rawNumericValue: info.num } : {}),
    });
  }
  return {
    name: "Sheet1",
    rows: 10,
    cols: 10,
    cells: map,
    merges: [],
    colWidths: new Map(),
    dxfs: [{ fill: "#bbf7d0", color: "#14532d", bold: true }],
  };
}

describe("Phase 103-4 (#1657) — linear MSG text cleanup & property caps", () => {
  it("scales linearly (N -> 2N ~ 2x steps) for trailing NULs, whitespace, and HTML meta scanning", () => {
    const small = cleanMsgTextWithStats(`${" ".repeat(500)}hello${"\0".repeat(500)}`, 10_000);
    const large = cleanMsgTextWithStats(`${" ".repeat(1_000)}hello${"\0".repeat(1_000)}`, 10_000);
    expect(small.text).toBe("hello");
    expect(large.text).toBe("hello");
    expect(large.steps / small.steps).toBeGreaterThan(1.8);
    expect(large.steps / small.steps).toBeLessThan(2.2);

    let smallMetaSteps = 0;
    let largeMetaSteps = 0;
    detectMsgHtmlCharset(ENC.encode('<meta name="a">'.repeat(40)), "utf-8", () => {
      smallMetaSteps += 1;
    });
    detectMsgHtmlCharset(ENC.encode('<meta name="a">'.repeat(80)), "utf-8", () => {
      largeMetaSteps += 1;
    });
    expect(largeMetaSteps / smallMetaSteps).toBeGreaterThan(1.8);
    expect(largeMetaSteps / smallMetaSteps).toBeLessThan(2.2);
    expect(
      detectMsgHtmlCharset(
        ENC.encode('<meta http-equiv="Content-Type" content="text/html; charset=euc-kr">'),
        "utf-8",
      ),
    ).toBe("euc-kr");
  });

  it("preserves normal synthetic MSG email and warns on oversized property/body values", () => {
    const normal = buildSyntheticMsg([
      { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("합성 테스트 메일  \0\0") },
      { name: "__substg1.0_0C1A001F", data: encodeUtf16LeZ("Alice Example") },
      { name: "__substg1.0_5D01001F", data: encodeUtf16LeZ("alice@example.invalid") },
      { name: "__substg1.0_0E04001F", data: encodeUtf16LeZ("bob@example.invalid") },
      { name: "__substg1.0_1000001F", data: encodeUtf16LeZ("안녕하세요, 테스트 본문입니다.") },
      {
        name: "__substg1.0_3707001F",
        folder: "__attach_version1.0_#00000000",
        data: encodeUtf16LeZ("spec.pdf"),
      },
      {
        name: "__substg1.0_37010102",
        folder: "__attach_version1.0_#00000000",
        data: ENC.encode("%PDF"),
      },
    ]);
    const parsedNormal = parseMsgBytes(normal, "normal.msg");
    expect(parsedNormal.subject).toBe("합성 테스트 메일");
    expect(parsedNormal.from).toBe("Alice Example <alice@example.invalid>");
    expect(parsedNormal.bodyText).toBe("안녕하세요, 테스트 본문입니다.");
    expect(parsedNormal.attachments[0]?.filename).toBe("spec.pdf");
    expect(parsedNormal.warnings).toBeUndefined();

    const oversized = buildSyntheticMsg([
      {
        name: "__substg1.0_0037001F",
        data: encodeUtf16LeZ("S".repeat(MAX_MSG_PROPERTY_CHARS + 50)),
      },
      { name: "__substg1.0_1000001F", data: encodeUtf16LeZ("B".repeat(MAX_EMAIL_BODY_CHARS + 50)) },
    ]);
    const parsedOver = parseMsgBytes(oversized, "oversized.msg");
    expect(parsedOver.subject.length).toBe(MAX_MSG_PROPERTY_CHARS);
    expect(parsedOver.bodyText.length).toBe(MAX_EMAIL_BODY_CHARS);
    expect(parsedOver.warnings).toEqual([EMAIL_WARNINGS.msgPropertyTruncated]);
  });
});

describe("Phase 103-4 (#1657) — linear IFC header/property parsing & caps", () => {
  it("scales linearly (N -> 2N ~ 2x steps) for unclosed \\X2\\ escapes, headers, and properties", () => {
    let x2Small = 0;
    let x2Large = 0;
    decodeStepStringLinear("\\X2\\0041".repeat(400), () => {
      x2Small += 1;
    });
    decodeStepStringLinear("\\X2\\0041".repeat(800), () => {
      x2Large += 1;
    });
    expect(x2Large / x2Small).toBeGreaterThan(1.8);
    expect(x2Large / x2Small).toBeLessThan(2.2);

    const smallHdr = extractIfcHeaderValueWithStats(
      `HEADER;FILE_DESCRIPTION(('${"FILE_SCHEMA ".repeat(200)}'),'2;1');FILE_SCHEMA(('IFC4'));ENDSEC;`,
      "FILE_SCHEMA",
    );
    const largeHdr = extractIfcHeaderValueWithStats(
      `HEADER;FILE_DESCRIPTION(('${"FILE_SCHEMA ".repeat(400)}'),'2;1');FILE_SCHEMA(('IFC4'));ENDSEC;`,
      "FILE_SCHEMA",
    );
    expect(smallHdr.value).toBe("IFC4");
    expect(largeHdr.steps / smallHdr.steps).toBeGreaterThan(1.8);
    expect(largeHdr.steps / smallHdr.steps).toBeLessThan(2.2);

    const smallProp = extractPropertySingleValueWithStats(`'P',$,IFCTEXT('${"x".repeat(400)}'),$`, {
      maxChars: 10_000,
    });
    const largeProp = extractPropertySingleValueWithStats(`'P',$,IFCTEXT('${"x".repeat(800)}'),$`, {
      maxChars: 10_000,
    });
    expect(largeProp.steps / smallProp.steps).toBeGreaterThan(1.8);
    expect(largeProp.steps / smallProp.steps).toBeLessThan(2.2);

    const buildDoc = (n: number) =>
      `ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;${Array.from(
        { length: n },
        (_, i) => `#${i + 1}=IFCPROPERTYSINGLEVALUE('Prop${i}',$,IFCTEXT('Value${i}'),$);`,
      ).join("\n")}ENDSEC;END-ISO-10303-21;`;
    const docSmall = parseIfcStepDocumentWithStats(buildDoc(40));
    const docLarge = parseIfcStepDocumentWithStats(buildDoc(80));
    expect(docLarge.steps / docSmall.steps).toBeGreaterThan(1.8);
    expect(docLarge.steps / docSmall.steps).toBeLessThan(2.2);
  });

  it("preserves normal IFC drawing and warns when header or property values exceed limits", () => {
    const normal = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_DESCRIPTION(('Synthetic BIM; model'),'2;1');",
      "FILE_NAME('floorplan.ifc');",
      "FILE_SCHEMA(('IFC4'));",
      "ENDSEC;",
      "DATA;",
      "#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "#2=IFCCARTESIANPOINT((100.,200.,0.));",
      "#3=IFCLOCALPLACEMENT($,#2);",
      "#4=IFCWALL('w1',$,'Wall ''A'' \\X2\\D55C\\X0\\\\X\\41',$,$,#3,$,$);",
      "#5=IFCPROPERTYSINGLEVALUE('Material',$,IFCLABEL('Concrete'),$);",
      "#6=IFCRELCONTAINEDINSPATIALSTRUCTURE('r1',$,$,$,(#4),#99);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    const doc = parseIfcStepDocument(normal);
    expect(doc.schema).toBe("IFC4");
    expect(doc.description).toBe("Synthetic BIM; model");
    expect(doc.fileName).toBe("floorplan.ifc");
    expect(doc.lengthUnit).toBe("mm");
    expect(doc.entities[0]?.name).toBe("Wall 'A' 한A");
    expect(doc.entities[0]?.point).toEqual([100, 200]);
    expect(doc.properties[0]).toEqual({ name: "Material", value: "Concrete" });
    expect(doc.relations[0]).toEqual({
      type: "IFCRELCONTAINEDINSPATIALSTRUCTURE",
      parentId: 99,
      childIds: [4],
    });
    expect(doc.warnings).toBeUndefined();

    const oversized = [
      "ISO-10303-21;HEADER;",
      `FILE_DESCRIPTION(('${"D".repeat(MAX_IFC_HEADER_VALUE_CHARS + 50)}'),'2;1');`,
      "FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
      `#1=IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('${"V".repeat(MAX_IFC_PROPERTY_VALUE_CHARS + 50)}'),$);`,
      "ENDSEC;END-ISO-10303-21;",
    ].join("\n");
    const overDoc = parseIfcStepDocument(oversized);
    expect(overDoc.description.length).toBe(MAX_IFC_HEADER_VALUE_CHARS);
    expect(overDoc.properties[0]?.value.length).toBe(MAX_IFC_PROPERTY_VALUE_CHARS);
    expect(overDoc.warnings).toEqual([IFC_VALUE_TRUNCATED_WARNING]);
  });
});

describe("Phase 103-4 (#1657) — linear XLSX phonetic (rPh) & CF formula processing + caps", () => {
  it("strips rPh linearly (N -> 2N ~ 2x steps) even for unclosed tags and preserves ruby base text", () => {
    const unclosedSmall = stripPhoneticRunsWithStats("<rPh>".repeat(500));
    const unclosedLarge = stripPhoneticRunsWithStats("<rPh>".repeat(1_000));
    expect(unclosedLarge.steps / unclosedSmall.steps).toBeGreaterThan(1.8);
    expect(unclosedLarge.steps / unclosedSmall.steps).toBeLessThan(2.2);
    expect(unclosedSmall.text).toBe("<rPh>".repeat(500));

    const openNoGtSmall = stripPhoneticRunsWithStats("<rPh ".repeat(500));
    const openNoGtLarge = stripPhoneticRunsWithStats("<rPh ".repeat(1_000));
    expect(openNoGtLarge.steps / openNoGtSmall.steps).toBeGreaterThan(1.8);
    expect(openNoGtLarge.steps / openNoGtSmall.steps).toBeLessThan(2.2);

    const balancedSmall = stripPhoneticRunsWithStats(
      '漢字<rPh sb="0" eb="2"><t>かんじ</t></rPh>'.repeat(200),
    );
    const balancedLarge = stripPhoneticRunsWithStats(
      '漢字<rPh sb="0" eb="2"><t>かんじ</t></rPh>'.repeat(400),
    );
    expect(balancedLarge.steps / balancedSmall.steps).toBeGreaterThan(1.8);
    expect(balancedLarge.steps / balancedSmall.steps).toBeLessThan(2.2);
    expect(balancedSmall.text).toBe("漢字".repeat(200));

    expect(stripPhoneticRuns('<t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh>')).toBe(
      "<t>東京</t>",
    );
    expect(stripPhoneticRuns('<t>大阪</t><rPh sb="0" eb="2"/>')).toBe("<t>大阪</t>");
    expect(
      parseSharedStrings('<sst><si><t>漢字</t><rPh sb="0" eb="2"><t>かんじ</t></rPh></si></sst>'),
    ).toEqual(["漢字"]);
    expect(
      parseXlsxRichRuns(
        '<r><rPr><b/></rPr><t>重要</t></r><rPh sb="0" eb="2"><t>じゅうよう</t></rPh>',
      ),
    ).toEqual([{ text: "重要", bold: true }]);
  });

  it("evaluates CF formulas linearly (N -> 2N ~ 2x steps), preserves normal rules, and warns on oversized formulas", () => {
    const sheet = makeSheet({ "0:0": { value: "50", num: 50 }, "0:1": { value: "120", num: 120 } });
    const small = evaluateCfNumericFormulaWithStats(`${"1+".repeat(300)}1`, sheet, 0, 1, 0, 0, {
      maxFormulaChars: 10_000,
    });
    const large = evaluateCfNumericFormulaWithStats(`${"1+".repeat(600)}1`, sheet, 0, 1, 0, 0, {
      maxFormulaChars: 10_000,
    });
    expect(small.value).toBe(301);
    expect(large.value).toBe(601);
    expect(large.steps / small.steps).toBeGreaterThan(1.8);
    expect(large.steps / small.steps).toBeLessThan(2.2);

    expect(evaluateCfNumericFormula("=A1*2+10", sheet, 0, 0, 0, 0)).toBe(110);
    expect(evaluateCfNumericFormula("=A1*2+10", sheet, 0, 1, 0, 0)).toBe(250);
    expect(evaluateCfNumericFormula("$A$1+5", sheet, 1, 2, 0, 0)).toBe(55);

    const normalSheet = makeSheet({
      "0:0": { value: "50", num: 50 },
      "0:1": { value: "120", num: 120 },
    });
    normalSheet.conditionalRules = [
      {
        sqref: "B1",
        type: "cellIs",
        operator: "greaterThan",
        dxfId: 0,
        priority: 1,
        colors: [],
        formulas: ["=$A$1*2+10"],
      },
    ];
    expect(buildConditionalFillMap(normalSheet).get("0:1")?.bgColor).toBe("#bbf7d0");
    expect(normalSheet.warnings).toBeUndefined();

    const longFormula = `${"1+".repeat(MAX_XLSX_CF_FORMULA_CHARS)}1`;
    const overSheet = makeSheet({ "0:0": { value: "50", num: 50 } });
    overSheet.conditionalRules = [
      {
        sqref: "A1",
        type: "cellIs",
        operator: "greaterThan",
        dxfId: 0,
        priority: 1,
        colors: [],
        formulas: [longFormula],
      },
      {
        sqref: "A1",
        type: "expression",
        dxfId: 0,
        priority: 2,
        colors: [],
        formulas: [longFormula],
      },
    ];
    expect(buildConditionalFillMap(overSheet).size).toBe(0);
    expect(overSheet.warnings).toEqual([XLSX_CF_FORMULA_TRUNCATED_WARNING]);
    expect(collectCfWarnings("Sheet1", overSheet.conditionalRules)).toEqual([
      XLSX_CF_FORMULA_TRUNCATED_WARNING,
    ]);
  });
});

describe("Phase 103-4 (#1657) — linear public form number parsing & length cap", () => {
  it("scales linearly (N -> 2N ~ 2x steps) with deterministic step counts", () => {
    const small = parseAcroFormNumberWithStats(`USD ${"1".repeat(200)}.50`, undefined, {
      maxChars: 10_000,
    });
    const large = parseAcroFormNumberWithStats(`USD ${"1".repeat(400)}.50`, undefined, {
      maxChars: 10_000,
    });
    expect(small.truncated).toBe(false);
    expect(large.steps / small.steps).toBeGreaterThan(1.8);
    expect(large.steps / small.steps).toBeLessThan(2.2);
  });

  it("caps oversized inputs without echoing payloads and preserves normal AcroForm number formats", () => {
    const giant = "9".repeat(MAX_ACROFORM_NUMBER_CHARS + 50);
    const overRes = parseAcroFormNumberWithStats(giant);
    expect(overRes.truncated).toBe(true);
    expect(Number.isNaN(overRes.value)).toBe(true);
    expect(overRes.steps).toBe(0);
    expect(Number.isNaN(parseAcroFormNumber(giant))).toBe(true);
    expect(afRangeValidate(giant, true, 0, true, 100).valid).toBe(false);
    expect(() => toRequiredNumber(giant, "amount")).toThrow(/exceeds length limit/);
    expect(() => afSimpleCalculate("SUM", ["a"], { a: giant })).toThrow(/exceeds length limit/);

    expect(parseAcroFormNumber("1,234.50")).toBe(1234.5);
    expect(parseAcroFormNumber("1.234,50")).toBe(1234.5);
    expect(parseAcroFormNumber("(USD 1,234.50)")).toBe(-1234.5);
    expect(parseAcroFormNumber("₩12,000원", 0)).toBe(12000);
    expect(Number.isNaN(parseAcroFormNumber("₩12,000원"))).toBe(true);
    expect(parseAcroFormNumber("1.5e-3")).toBeCloseTo(0.0015, 10);
    expect(parseAcroFormNumber("0,125")).toBe(0.125);
    expect(Number.isNaN(parseAcroFormNumber("1,234"))).toBe(true);
    expect(Number.isNaN(parseAcroFormNumber("1.234"))).toBe(true);
    expect(parseAcroFormNumber("1.234", 2)).toBe(1234);
    expect(parseAcroFormNumber("1,234", 2)).toBe(1.234);
    expect(Object.is(parseAcroFormNumber(-0), 0)).toBe(true);
    expect(parseAcroFormNumber("   ")).toBe(0);
    expect(afNumberFormat(1234.5, 2, 0, 0, 0, "$")).toBe("$1,234.50");
  });
});
