import { describe, expect, it } from "vitest";
import { detectXfaInPdf, parseXfaXml } from "../src/xfa-parser.js";

describe("xfa-parser", () => {
  it("detects /XFA streams in PDF bytes", () => {
    const xfaPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Type /Catalog /AcroForm << /XFA 5 0 R >> >> endobj\n%%EOF",
    );
    const regularPdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Type /Catalog /AcroForm << /Fields [] >> >> endobj\n%%EOF",
    );
    expect(detectXfaInPdf(xfaPdf)).toBe(true);
    expect(detectXfaInPdf(regularPdf)).toBe(false);
  });

  it("extracts read-only XFA fields with captions, widget types, and dataset overrides", () => {
    const xml = `
      <template>
        <subform>
          <field name="applicant">
            <caption><value><text>Applicant &amp; Name</text></value></caption>
            <ui><textEdit/></ui>
            <value><text>Old Name</text></value>
          </field>
          <field name="agree">
            <caption><value><text>Terms</text></value></caption>
            <ui><checkButton/></ui>
            <value><integer>1</integer></value>
          </field>
          <field name="signDate">
            <ui><dateTimeEdit/></ui>
            <value><date>2026-12-25</date></value>
          </field>
          <field name="sigBox">
            <ui><signature/></ui>
          </field>
        </subform>
      </template>
      <xfa:datasets>
        <xfa:data>
          <applicant>Kim Taebin</applicant>
          <extraNote>Dataset Only</extraNote>
        </xfa:data>
      </xfa:datasets>
    `;

    const result = parseXfaXml(xml);
    expect(result.isXfa).toBe(true);
    expect(result.warning).toContain("read-only");
    expect(result.fields).toHaveLength(5);
    expect(result.fields[0]).toEqual({
      name: "applicant",
      caption: "Applicant & Name",
      value: "Kim Taebin",
      type: "text",
      readOnly: true,
    });
    expect(result.fields[1]?.type).toBe("checkbox");
    expect(result.fields[2]?.type).toBe("date");
    expect(result.fields[2]?.value).toBe("2026-12-25");
    expect(result.fields[3]?.type).toBe("signature");
    expect(result.fields[4]).toEqual({
      name: "extraNote",
      caption: "extraNote",
      value: "Dataset Only",
      type: "text",
      readOnly: true,
    });
  });

  it.each([
    ["in", 36],
    ["mm", 36 / 25.4],
    ["CM", 36 / 2.54],
    ["pt", 0.5],
    ["", 0.5],
  ])("#4207 parses fractional geometry with or without the leading zero (%s)", (unit, points) => {
    const xml = `<template>
      <field name="short" x=".5${unit}" y="-.5${unit}" w=".5${unit}" h=".5 ${unit}"></field>
      <field name="full" x="0.5${unit}" y="-0.5${unit}" w="0.5${unit}" h="0.5${unit}"></field>
    </template>`;
    const [short, full] = parseXfaXml(xml).fields;
    for (const field of [short, full]) {
      expect(field).toMatchObject({ xPt: points, yPt: -points, widthPt: points, heightPt: points });
    }
  });

  it.each([".", "-.", "1..5in", "..5mm", ".5pt-extra", ".5px", ".5in 2pt", "1e-2in"])(
    "#4207 rejects malformed or unsupported measurement %j",
    (value) => {
      const { fields } = parseXfaXml(`<template><field name="a" x="${value}"></field></template>`);
      expect(fields[0]).not.toHaveProperty("xPt");
    },
  );
});

describe("XFA exact template attributes (#4205)", () => {
  const simulated = `desc=" name='fake' x='99pt' y='88pt' w='77pt' h='66pt'"`;
  const attributes = "name='real' x='4pt' y='5pt' w='6pt' h='7pt'";

  it.each([
    [`${simulated} ${attributes}`],
    [`${attributes} ${simulated}`],
    [`data-name='wrong' other:name='also-wrong' other:x='99pt' ${attributes}`],
    [`${attributes} data-name='wrong' other:name='also-wrong' other:x='99pt'`],
  ])("ignores lookalike attributes in %s", (header) => {
    const fields = parseXfaXml(`<template><field ${header}></field></template>`).fields;
    expect(fields).toMatchObject([{ name: "real", xPt: 4, yPt: 5, widthPt: 6, heightPt: 7 }]);
  });

  it("preserves the subform path and adds only its actual offsets", () => {
    const xml = `<template>
      <subform desc=" name='other' x='99pt'" name="actual" x="2pt">
        <field name="amount" x="4pt"></field>
      </subform>
      <subform name="other"><field name="amount"></field></subform>
    </template>
    <xfa:datasets><xfa:data>
      <actual><amount>100</amount></actual><other><amount>200</amount></other>
    </xfa:data></xfa:datasets>`;
    expect(parseXfaXml(xml).fields).toMatchObject([
      { name: "amount", value: "100", xPt: 6 },
      { name: "amount", value: "200" },
    ]);
  });

  it("does not synthesize a name or coordinate from an unrelated attribute", () => {
    const xml = `<template>
      <field data-name="wrong" ext:name="also-wrong"></field>
      <field name="A &amp;amp; B" desc=" x='99pt'"></field>
    </template>`;
    const fields = parseXfaXml(xml).fields;
    expect(fields).toMatchObject([{ name: "A &amp; B" }]);
    expect(fields[0]?.xPt).toBeUndefined();
  });

  it("uses actual save attributes to distinguish display and stored choice items", () => {
    const xml = `<template><field name="choice">
      <ui><choiceList/></ui>
      <items desc=" save='1'" data-save="1"><text>Display choice</text></items>
      <items save="1"><text>Saved code</text></items>
      <items><text>Second display set</text></items>
    </field></template>`;
    expect(parseXfaXml(xml).fields).toMatchObject([{ options: ["Display choice"] }]);
  });
});

describe("XFA text and CDATA boundaries (#4203)", () => {
  const mixed = "&lt;|<![CDATA[&lt;]]>|&amp;lt;|<![CDATA[&]]>lt;|&#60;";
  const expected = "<|&lt;|&lt;|&lt;|<";

  it("decodes ordinary dataset text once and preserves CDATA", () => {
    const xml = `<xfa:datasets><xfa:data>
      <literal><![CDATA[&lt;]]></literal>
      <plain>&lt;</plain>
      <mixed>  ${mixed}  </mixed>
    </xfa:data></xfa:datasets>`;
    expect(parseXfaXml(xml).fields).toMatchObject([
      { name: "literal", value: "&lt;" },
      { name: "plain", value: "<" },
      { name: "mixed", value: `  ${expected}  ` },
    ]);
  });

  it("preserves CDATA in choice text, captions, and inline defaults", () => {
    const xml = `<template>
      <field name="default">
        <caption><value><text>  ${mixed}  </text></value></caption>
        <value><text>  ${mixed}  </text></value>
      </field>
      <field name="choice">
        <ui><choiceList/></ui>
        <items><text><![CDATA[&lt;]]></text><text>&lt;</text><text>  ${mixed}  </text></items>
      </field>
    </template>`;
    expect(parseXfaXml(xml).fields).toMatchObject([
      { name: "default", caption: expected, value: expected },
      { name: "choice", options: ["&lt;", "<", expected] },
    ]);
  });
});

describe("XFA template and datasets boundaries (#4206)", () => {
  it("returns a dataset field element as a value without adding the fake template field", () => {
    const xml = '<xfa:datasets><xfa:data><field name="fake">test</field></xfa:data></xfa:datasets>';
    expect(parseXfaXml(xml).fields).toMatchObject([{ name: "field", value: "test" }]);
  });

  it("does not use template-like data elements to set field metadata or page index", () => {
    const xml = `<d:datasets xmlns:d="http://www.xfa.org/schema/xfa-data/1.0/"><d:data>
      <pageArea><field name="fake">test</field></pageArea>
    </d:data></d:datasets>
    <template><subform name="form">
      <field name="real"><value><text>Real default</text></value></field>
    </subform></template>`;
    const { fields } = parseXfaXml(xml);
    expect(fields).toMatchObject([
      { name: "real", value: "Real default" },
      { name: "field", value: "test" },
    ]);
    expect(fields[0]?.pageIndex).toBeUndefined();
  });

  it("skips secondary namespace-qualified datasets and keeps a standalone field fragment", () => {
    const xml = `<p:datasets xmlns:p="http://www.xfa.org/schema/xfa-data/1.0/">
      <p:data><note>saved</note></p:data>
      <p:data><field name="fake">ignored secondary data</field></p:data>
    </p:datasets>
    <field name="standalone"><value><text>Fragment</text></value></field>`;
    expect(parseXfaXml(xml).fields).toMatchObject([
      { name: "standalone", value: "Fragment" },
      { name: "note", value: "saved" },
    ]);
  });

  it("keeps binding template values in a standalone legacy data packet", () => {
    const xml = `<field name="real"><value><text>Default</text></value></field>
      <data><real>Saved</real><field name="fake">test</field></data>`;
    expect(parseXfaXml(xml).fields).toMatchObject([
      { name: "real", value: "Saved" },
      { name: "field", value: "test" },
    ]);
  });
});
