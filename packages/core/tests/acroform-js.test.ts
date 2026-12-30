import { describe, expect, it } from "vitest";
import {
  afNumberFormat,
  afPercentFormat,
  afRangeValidate,
  afSimpleCalculate,
  evaluateFormCalculations,
  evaluateSafeArithmetic,
  executeAcroFormScript,
} from "../src/acroform-js.js";

describe("Slice 29.2 safe AcroForm JS engine (#354)", () => {
  it("evaluates AFSimple_Calculate ops cleanly", () => {
    const values = { a: 10, b: 20, c: "30.5" };
    expect(afSimpleCalculate("SUM", ["a", "b", "c"], values)).toBeCloseTo(60.5);
    expect(afSimpleCalculate("AVG", ["a", "b"], values)).toBeCloseTo(15);
    expect(afSimpleCalculate("PRD", ["a", "b"], values)).toBeCloseTo(200);
    expect(afSimpleCalculate("MIN", ["a", "b", "c"], values)).toBe(10);
    expect(afSimpleCalculate("MAX", ["a", "b", "c"], values)).toBeCloseTo(30.5);
  });

  it("formats numbers, currency, percentages, and validates ranges", () => {
    expect(afNumberFormat(1234.5, 2, 0, 0, 0, "$", true)).toBe("$1,234.50");
    expect(afNumberFormat(-42.1, 2, 0, 2, 0, "$", true)).toBe("($42.10)");
    expect(afNumberFormat(1234.5, 2, 2, 0, 0, "€", false)).toBe("1.234,50€");
    expect(afPercentFormat(0.185, 1, 0)).toBe("18.5%");
    expect(afRangeValidate(5, true, 1, true, 10)).toEqual({ valid: true });
    expect(afRangeValidate(15, true, 1, true, 10).valid).toBe(false);
    expect(afRangeValidate(0, true, 1, true, 10).valid).toBe(false);
  });

  it.each(["1$2", "1 USD 2", "1€ .2", "1e$2"])(
    "#4150 rejects currency tokens inside the numeric value (%s)",
    (value) => {
      expect(afRangeValidate(value, true, 12, true, 12).valid).toBe(false);
      expect(() => afSimpleCalculate("SUM", ["item"], { item: value })).toThrow(
        /Invalid numeric value/,
      );
    },
  );

  it.each([
    ["USD 1\u202f234.5", 1234.5],
    ["1\u00a0234.5 EUR", 1234.5],
    ["-$12", -12],
    ["$-12", -12],
    ["(12 €)", -12],
  ])("#4150 keeps valid currency placement and digit spacing (%s)", (value, expected) => {
    expect(afRangeValidate(value, true, expected, true, expected).valid).toBe(true);
    expect(afSimpleCalculate("SUM", ["item"], { item: value })).toBe(expected);
  });

  it.each([
    ["USD", true],
    ["USD ", true],
    ["USD", false],
    [" USD", false],
  ] as const)("#4151 roundtrips a currency code (%s, prepend=%s)", (currency, prepend) => {
    const formatted = afNumberFormat(12, 2, 0, 0, 0, currency, prepend);
    expect(afRangeValidate(formatted, true, 12, true, 12).valid).toBe(true);
    expect(afSimpleCalculate("SUM", ["item"], { item: formatted })).toBe(12);
  });

  it.each(["1USD2", "USDX12", "XUSD12", "12EURabc", "12_USD"])(
    "#4151 rejects interior codes and codes contained in identifiers (%s)",
    (value) => {
      expect(afRangeValidate(value, true, 12, true, 12).valid).toBe(false);
      expect(() => afSimpleCalculate("SUM", ["item"], { item: value })).toThrow(
        /Invalid numeric value/,
      );
    },
  );

  it("evaluates safe arithmetic and ordered form calculation pipelines", () => {
    expect(evaluateSafeArithmetic("(qty * price) + 5", { qty: 3, price: 12.5 })).toBeCloseTo(42.5);
    const out = evaluateFormCalculations(
      [
        {
          name: "subtotal",
          calculate: 'AFSimple_Calculate("SUM", "item1", "item2")',
          format: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
        {
          name: "tax",
          calculate: "subtotal * 0.1",
          validate: "AFRange_Validate(true, 0, true, 1000)",
          format: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
        {
          name: "discountPct",
          format: "AFPercent_Format(1, 0)",
        },
      ],
      { item1: 100, item2: 50, discountPct: 0.15 },
    );
    expect(out.values.subtotal).toBe(150);
    expect(out.formatted.subtotal).toBe("$150.00");
    expect(out.values.tax).toBe(15);
    expect(out.formatted.tax).toBe("$15.00");
    expect(out.formatted.discountPct).toBe("15.0%");
    expect(out.errors).toEqual({});
  });

  it("strictly rejects code-injection and prototype-pollution payloads", () => {
    const payloads = [
      'eval("1+1")',
      'Function("return 1")()',
      "constructor.constructor('return process')()",
      "__proto__.polluted = 1",
      "window.alert(1)",
      "globalThis.fetch('https://evil.test')",
      "process.exit(1)",
      "a; b",
      "() => 1",
    ];
    for (const payload of payloads) {
      expect(() => executeAcroFormScript(payload, { a: 1, b: 2 })).toThrow();
    }
  });
});
