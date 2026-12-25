import { describe, expect, it } from "vitest";
import {
  afNumberFormat,
  afRangeValidate,
  afSimpleCalculate,
  evaluateFormCalculations,
  executeAcroFormScript,
} from "../src/acroform-js.js";
import { parseAcroFormNumber } from "../src/acroform-sandbox.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  buildChoiceAppearanceStream,
  parseChoiceFieldOptions,
  resolveChoiceSelection,
} from "../src/worker/pdfium-form-opt.js";

describe("Batch 10 AcroForm JS (#528, #529, #546)", () => {
  it("#528 rejects ambiguous single-separator 3-digit strings without sepStyle and round-trips with sepStyle", () => {
    const intEuro = afNumberFormat(1234, 0, 2); // "1.234"
    const fracEuro = afNumberFormat(1.234, 3, 2); // "1,234"
    expect(intEuro).toBe("1.234");
    expect(fracEuro).toBe("1,234");

    // Without sepStyle, both are ambiguous and must NOT silently turn into 1.234 or 1234!
    expect(Number.isNaN(parseAcroFormNumber(intEuro))).toBe(true);
    expect(Number.isNaN(parseAcroFormNumber(fracEuro))).toBe(true);
    expect(() => afSimpleCalculate("SUM", ["a"], { a: intEuro })).toThrowError();
    expect(afRangeValidate(intEuro, true, 1234, true, 1234).valid).toBe(false);

    // With explicit sepStyle=2, both round-trip accurately!
    expect(afSimpleCalculate("SUM", ["a"], { a: intEuro }, { sepStyle: 2 })).toBe(1234);
    expect(afSimpleCalculate("SUM", ["a"], { a: fracEuro }, { sepStyle: 2 })).toBeCloseTo(1.234, 6);
    expect(afRangeValidate(intEuro, true, 1234, true, 1234, { sepStyle: 2 }).valid).toBe(true);
    expect(afRangeValidate(fracEuro, true, 1.234, true, 1.234, { sepStyle: 2 }).valid).toBe(true);
  });

  it("#529 flags division/modulo by zero while keeping unrelated fields evaluated", () => {
    expect(executeAcroFormScript("10/0", {}).valid).toBe(false);
    expect(executeAcroFormScript("10%0", {}).valid).toBe(false);

    const ok = evaluateFormCalculations(
      [
        { name: "total", calculate: "1+10/b" },
        { name: "other", calculate: "2+3" },
      ],
      { b: 2 },
    );
    expect(ok.values.total).toBe(6);
    expect(ok.errors).toEqual({});

    const bad = evaluateFormCalculations(
      [
        { name: "total", calculate: "1+10/b" },
        { name: "other", calculate: "2+3" },
      ],
      { b: 0 },
    );
    expect(bad.errors.total).toMatch(/Division by zero/);
    expect(bad.values.other).toBe(5);
    expect(bad.errors.other).toBeUndefined();
  });

  it("#546 supports comma-separated field lists and parentheses inside quoted currency symbols", () => {
    const sum = executeAcroFormScript('AFSimple_Calculate("SUM", "a, b")', { a: 1, b: 2 });
    expect(sum.valid).toBe(true);
    expect(sum.value).toBe(3);

    const fmt = executeAcroFormScript('AFNumber_Format(0,0,0,0,"(원)",false)', {}, 5);
    expect(fmt.valid).toBe(true);
    expect(fmt.value).toBe("5(원)");
  });
});

describe("Batch 10 PDFium choice /Opt & /AP helpers (#551, #552)", () => {
  it("#551/#552 parses plain strings, [export, label] pairs, indirect /Opt, and /Kids parent inheritance", () => {
    const pdf = encodeRawLatin1(
      [
        "%PDF-1.7",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 6 0 R] >> >>\nendobj",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Annots [5 0 R 6 0 R] >>\nendobj",
        "4 0 obj\n<< /FT /Ch /T (city) /Opt [(Seoul) (Jeju) (Busan)] /Kids [5 0 R] >>\nendobj",
        "5 0 obj\n<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [10 10 120 30] >>\nendobj",
        "6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Ch /T (country) /Opt 7 0 R /Rect [10 50 120 70] >>\nendobj",
        "7 0 obj\n[[(US) (America)] [(KR) (Korea \\(South\\))]]\nendobj",
      ].join("\n"),
    );

    expect(parseChoiceFieldOptions(pdf, "city")).toEqual([
      { value: "Seoul", label: "Seoul" },
      { value: "Jeju", label: "Jeju" },
      { value: "Busan", label: "Busan" },
    ]);

    const countries = parseChoiceFieldOptions(pdf, "country");
    expect(countries).toEqual([
      { value: "US", label: "America" },
      { value: "KR", label: "Korea (South)" },
    ]);

    expect(resolveChoiceSelection(countries, "America")).toEqual({
      exportValue: "US",
      displayLabel: "America",
      index: 0,
    });
    expect(resolveChoiceSelection(countries, "KR")).toEqual({
      exportValue: "KR",
      displayLabel: "Korea (South)",
      index: 1,
    });

    const ap = buildChoiceAppearanceStream("Korea (South)", 110, 20);
    expect(ap).toContain("(Korea \\(South\\)) Tj");
  });
});
