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
});
