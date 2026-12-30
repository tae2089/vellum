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
