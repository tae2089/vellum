import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { decodeHtmlEntities } from "../src/pdf-convert-text.js";
import { MAX_XFA_FIELDS, MAX_XFA_VALUES, parseXfaXml } from "../src/xfa-parser.js";
import {
  extractXfaChoiceOptions,
  MAX_XFA_CHOICE_ITEMS,
  MAX_XFA_CHOICE_LISTS,
} from "../src/xfa-template-meta.js";
import { scalingRatio } from "./helpers/scaling-ratio.js";

describe("Phase 92-2: XFA shared entities, linear parsing, subform coords & repeating rows", () => {
  describe("#1333 shared numeric character reference decoder", () => {
    it("decodes XFA choice items safely with Korean, emoji, and invalid code points", () => {
      const body = `
        <items>
          <text>&#54620;&#44544; &#x1F600;</text>
          <text>&#xD55C;&#xAE00; &#128512;</text>
          <text>Bad &#x110000; &#99999999; &#xD800; &#0; &#xFFFF; OK</text>
          <text>A &amp; B &amp;#65;</text>
        </items>
      `;
      const opts = extractXfaChoiceOptions(body);
      expect(opts).toEqual([
        "한글 😀",
        "한글 😀",
        "Bad \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD OK",
        "A & B &#65;",
      ]);
    });

    it("decodes PDF text conversion HTML entities safely without aborting on invalid refs", () => {
      expect(decodeHtmlEntities("&#54620;&#44544; &#x1F600; &copy; &nbsp;A&mdash;B")).toBe(
        "한글 😀 (c)  A-B",
      );
      expect(decodeHtmlEntities("x&#x110000;y&#99999999;z&#xD800;w&#0;!")).toBe(
        "x\uFFFDy\uFFFDz\uFFFDw\uFFFD!",
      );
      expect(decodeHtmlEntities("&#xD55C;&#xAE00; &#128640; end")).toBe("한글 🚀 end");
    });

    it("handles mixed valid and invalid numeric refs inside parseXfaXml choice fields", () => {
      const xml = `
        <template>
          <field name="city">
            <caption>&#54620;&#44544;&#x110000;</caption>
            <ui><choiceList/></ui>
            <items>
              <text>&#xD55C;&#xAE00;&#x1F600;</text>
              <text>Bad&#99999999;Ok</text>
            </items>
          </field>
        </template>
      `;
      const res = parseXfaXml(xml);
      expect(res.fields[0]?.caption).toBe("한글\uFFFD");
      expect(res.fields[0]?.options).toEqual(["한글😀", "Bad\uFFFDOk"]);
    });
  });

  describe("#1408 linear XFA choice list parsing and limits", () => {
    it("prefers display items over save=1, falls back to save=1, and handles value tags", () => {
      const both =
        '<items save="1"><text>1</text><text>2</text></items>' +
        "<items><text>Seoul</text><integer>10</integer><decimal>2.5</decimal><date>2026-12-27</date><text>  </text></items>";
      expect(extractXfaChoiceOptions(both)).toEqual(["Seoul", "10", "2.5", "2026-12-27", ""]);

      const saveOnly = '<items save="1"><text>A</text><text>B</text></items>';
      expect(extractXfaChoiceOptions(saveOnly)).toEqual(["A", "B"]);

      const malformed = `<items>${"<text>unclosed".repeat(200)}`;
      expect(extractXfaChoiceOptions(malformed)).toBeUndefined();
    });

    it("#4208 keeps empty option indexes in display and save-only lists", () => {
      const onlySaved = '<items save="1"><text/><text>1</text><text></text><text>2</text></items>';
      const displayed = "<items><text/><text>A</text><text></text><text>B</text></items>";
      expect(extractXfaChoiceOptions(onlySaved)).toEqual(["", "1", "", "2"]);
      expect(extractXfaChoiceOptions(onlySaved + displayed)).toEqual(["", "A", "", "B"]);
    });

    it("#4208 distinguishes no list, an empty list, and an empty item", () => {
      const xml = `<template>
        <field name="missing"><ui><choiceList/></ui></field>
        <field name="empty"><ui><choiceList/></ui><items/></field>
        <field name="paired"><ui><choiceList/></ui><items></items></field>
        <field name="blank"><ui><choiceList/></ui><items><text/></items></field>
      </template>`;
      expect(parseXfaXml(xml).fields.map((field) => field.options)).toEqual([
        undefined,
        [],
        [],
        [""],
      ]);
    });

    it.each(["<text/>", "<text></text>"])("#4208 counts %s toward the option cap", (entry) => {
      const atLimit = entry.repeat(MAX_XFA_CHOICE_ITEMS);
      expect(extractXfaChoiceOptions(`<items>${atLimit}</items>`)).toHaveLength(
        MAX_XFA_CHOICE_ITEMS,
      );
      expect(() => extractXfaChoiceOptions(`<items>${atLimit}${entry}</items>`)).toThrow(
        VellumError,
      );
    });

    it("enforces choice list count and item count limits", () => {
      const tooManyLists = "<items><text>a</text></items>".repeat(MAX_XFA_CHOICE_LISTS + 1);
      expect(() => extractXfaChoiceOptions(tooManyLists)).toThrow(VellumError);
      try {
        extractXfaChoiceOptions(tooManyLists);
      } catch (err) {
        expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      }

      const tooManyItems = `<items>${"<text>v</text>".repeat(MAX_XFA_CHOICE_ITEMS + 1)}</items>`;
      expect(() => extractXfaChoiceOptions(tooManyItems)).toThrow(VellumError);
      try {
        extractXfaChoiceOptions(tooManyItems);
      } catch (err) {
        expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      }
    });

    it("scales linearly (~2x work per doubling of the input) on malformed unclosed choice markup", () => {
      const makeInput = (n: number) => `<items>${"<text>x".repeat(n)}<noise/>`;
      const small = makeInput(4000);
      const large = makeInput(16000);
      const { ratio } = scalingRatio(
        () => {
          extractXfaChoiceOptions(small);
        },
        () => {
          extractXfaChoiceOptions(large);
        },
        3.2,
        0.05,
      );
      // Quadratic would be ~4x+; linear stays around 2x (allow generous CI margin).
      expect(ratio).toBeLessThan(3.2);
    });
  });

  describe("#1438 empty dataset override, subform offsets, and repeating item rows", () => {
    it("lets explicit empty dataset values (paired and self-closing) override defaults", () => {
      const xml = `
        <template>
          <subform name="form1">
            <field name="clearedPair"><value><text>Default A</text></value></field>
            <field name="clearedSelf"><value><text>Default B</text></value></field>
            <field name="clearedSpace"><value><text>Default C</text></value></field>
            <field name="untouched"><value><text>Default D</text></value></field>
          </subform>
        </template>
        <xfa:datasets>
          <xfa:data>
            <form1>
              <clearedPair></clearedPair>
              <clearedSelf/>
              <clearedSpace>   </clearedSpace>
              <unusedEmpty/>
            </form1>
          </xfa:data>
        </xfa:datasets>
      `;
      const res = parseXfaXml(xml);
      const byName = new Map(res.fields.map((f) => [f.name, f.value]));
      expect(byName.get("clearedPair")).toBe("");
      expect(byName.get("clearedSelf")).toBe("");
      expect(byName.get("clearedSpace")).toBe("");
      expect(byName.get("untouched")).toBe("Default D");
      expect(byName.has("unusedEmpty")).toBe(false);
    });

    it("adds parent and nested subform x/y offsets to child field coordinates", () => {
      const xml = `
        <template>
          <subform name="sec1" x="36pt" y="72pt">
            <field name="first" x="4pt" y="8pt" w="100pt" h="20pt"><ui><textEdit/></ui></field>
            <subform name="inner" x="1in" y="10pt">
              <field name="nested"><ui><textEdit/></ui></field>
            </subform>
          </subform>
          <subform name="sec2" x="220pt" y="160pt">
            <field name="second"><ui><textEdit/></ui></field>
          </subform>
          <subform name="noCoords">
            <field name="plain"><ui><textEdit/></ui></field>
          </subform>
        </template>
      `;
      const res = parseXfaXml(xml);
      const byName = new Map(res.fields.map((f) => [f.name, f]));
      expect(byName.get("first")?.xPt).toBe(40);
      expect(byName.get("first")?.yPt).toBe(80);
      expect(byName.get("nested")?.xPt).toBe(108);
      expect(byName.get("nested")?.yPt).toBe(82);
      expect(byName.get("second")?.xPt).toBe(220);
      expect(byName.get("second")?.yPt).toBe(160);
      expect(byName.get("plain")?.xPt).toBeUndefined();
      expect(byName.get("plain")?.yPt).toBeUndefined();
    });

    it("binds each repeating item row to its own distinct indexed value with template metadata", () => {
      // Single template row expanded against two dataset rows (with empty second row override case)
      const singleTemplate = `
        <template>
          <subform name="form1">
            <subform name="row" x="20pt" y="40pt">
              <field name="item" w="80pt" h="18pt">
                <caption>Item Label</caption>
                <ui><textEdit/></ui>
                <value><text>DEFAULT</text></value>
              </field>
            </subform>
          </subform>
        </template>
        <xfa:datasets>
          <xfa:data>
            <form1>
              <row><item>1</item></row>
              <row><item>2</item></row>
            </form1>
          </xfa:data>
        </xfa:datasets>
      `;
      const expanded = parseXfaXml(singleTemplate);
      expect(expanded.fields.map((f) => f.value)).toEqual(["1", "2"]);
      expect(expanded.fields[0]?.caption).toBe("Item Label");
      expect(expanded.fields[1]?.caption).toBe("Item Label");
      expect(expanded.fields[1]?.xPt).toBe(20);
      expect(expanded.fields[1]?.yPt).toBe(40);

      // Explicitly repeated template rows with distinct subform coordinates and empty row 2
      const repeatedTemplate = `
        <template>
          <subform name="row" x="10pt" y="10pt"><field name="item"><value><text>DEF</text></value></field></subform>
          <subform name="row" x="10pt" y="40pt"><field name="item"><value><text>DEF</text></value></field></subform>
        </template>
        <xfa:datasets>
          <xfa:data>
            <wrapper>
              <row><item>1</item></row>
              <row><item>2</item></row>
            </wrapper>
          </xfa:data>
        </xfa:datasets>
      `;
      const repRes = parseXfaXml(repeatedTemplate);
      expect(repRes.fields.map((f) => ({ value: f.value, yPt: f.yPt }))).toEqual([
        { value: "1", yPt: 10 },
        { value: "2", yPt: 40 },
      ]);

      // Empty second repeating row overrides default value instead of falling back
      const emptySecondRow = `
        <template>
          <subform name="row"><field name="item"><value><text>DEF</text></value></field></subform>
        </template>
        <xfa:datasets>
          <xfa:data>
            <row><item>1</item></row>
            <row><item/></row>
          </xfa:data>
        </xfa:datasets>
      `;
      expect(parseXfaXml(emptySecondRow).fields.map((f) => f.value)).toEqual(["1", ""]);
    });
  });

  describe("#1489 linear XFA field parsing, indexed value lookup, and limits", () => {
    it("enforces field count and value count limits", () => {
      const manyFields = `<template>${'<field name="f"></field>'.repeat(MAX_XFA_FIELDS + 1)}</template>`;
      expect(() => parseXfaXml(manyFields)).toThrow(VellumError);
      try {
        parseXfaXml(manyFields);
      } catch (err) {
        expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      }

      const manyValues =
        "<template/>" +
        `<xfa:datasets><xfa:data>${"<v>1</v>".repeat(MAX_XFA_VALUES + 1)}</xfa:data></xfa:datasets>`;
      expect(() => parseXfaXml(manyValues)).toThrow(VellumError);
      try {
        parseXfaXml(manyValues);
      } catch (err) {
        expect((err as VellumError).code).toBe("PDF_DATA_LIMIT_EXCEEDED");
      }
    });

    it("preserves repeating rows, suffix matching, ambiguous leaf names, and unique name fallback", () => {
      const xml = `
        <template>
          <subform name="sec">
            <field name="uniqueName"></field>
            <field name="dup"></field>
          </subform>
          <subform name="row"><field name="item"></field></subform>
        </template>
        <xfa:datasets>
          <xfa:data>
            <other>
              <uniqueName>MATCHED</uniqueName>
              <dup>A</dup>
              <dup>B</dup>
              <row><item>10</item></row>
              <row><item>20</item></row>
            </other>
          </xfa:data>
        </xfa:datasets>
      `;
      const res = parseXfaXml(xml);
      const unique = res.fields.find((f) => f.name === "uniqueName");
      const dup = res.fields.find((f) => f.name === "dup");
      const items = res.fields.filter((f) => f.name === "item");
      expect(unique?.value).toBe("MATCHED");
      expect(dup?.value).toBe("");
      expect(res.warning).toContain("Ambiguous dataset values left blank for: dup");
      expect(items.map((i) => i.value)).toEqual(["10", "20"]);
    });

    it("scales linearly (~2x work per doubling of the input) for field parsing and suffix-indexed lookup", () => {
      const makeDoc = (n: number) => {
        const fields = Array.from(
          { length: n },
          (_, i) => `<field name="f${i}"><caption>C${i}</caption><ui><textEdit/></ui></field>`,
        ).join("");
        const leaves = Array.from({ length: n }, (_, i) => `<f${i}>val_${i}</f${i}>`).join("");
        return (
          `<template><subform name="form1">${fields}</subform></template>` +
          `<xfa:datasets><xfa:data><wrap><form1>${leaves}</form1></wrap></xfa:data></xfa:datasets>`
        );
      };
      const doc1 = makeDoc(1000);
      const doc2 = makeDoc(4000);
      const { ratio } = scalingRatio(
        () => {
          const r = parseXfaXml(doc1);
          expect(r.fields.length).toBe(1000);
        },
        () => {
          const r = parseXfaXml(doc2);
          expect(r.fields.length).toBe(4000);
        },
        3.5,
        1.0,
      );
      // Quadratic lookup/regex would be ~4x+; linear stays near 2x.
      expect(ratio).toBeLessThan(3.5);
    });

    it("stays linear on malformed unclosed <field> tags", () => {
      const makeMalformed = (n: number) => `<template>${'<field name="u">'.repeat(n)}</template>`;
      const { ratio } = scalingRatio(
        () => {
          parseXfaXml(makeMalformed(2500));
        },
        () => {
          parseXfaXml(makeMalformed(10000));
        },
        3.5,
        1.0,
      );
      expect(ratio).toBeLessThan(3.5);
    });
  });
});
