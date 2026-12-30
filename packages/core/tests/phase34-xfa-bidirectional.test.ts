import { describe, expect, it } from "vitest";
import { detectXfaInPdf, parseXfaXml } from "../src/xfa-parser.js";
import {
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
  updateXfaDatasetsXml,
} from "../src/xfa-writer.js";

import { buildXfaPdf } from "./xfa-pdf-fixture.js";

describe("Phase 34.2 — Bidirectional XFA datasets editing & PDF save", () => {
  const sampleXfa = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
    <template><subform name="form1">
      <field name="applicant"><caption>신청인</caption><ui><textEdit/></ui></field>
      <field name="department"><caption>부서</caption><ui><textEdit/></ui></field>
      <field name="amount"><caption>신청 금액</caption><ui><numericEdit/></ui></field>
    </subform></template>
    <xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
      <xfa:data><form1><applicant>홍길동</applicant><department>개발팀</department></form1></xfa:data>
    </xfa:datasets>
  </xdp:xdp>`;

  it("updates existing values, inserts missing fields, and escapes XML safely", () => {
    const next = updateXfaDatasetsXml(sampleXfa, {
      applicant: '김철수 <Team & "Co">',
      amount: "1500000",
    });
    expect(next).toContain("김철수 &lt;Team &amp; &quot;Co&quot;&gt;");
    expect(next).toContain("<amount>1500000</amount>");
    expect(next).toContain("<department>개발팀</department>");
    expect(next).toContain("<template>");
  });

  it("roundtrips XFA edits through incremental PDF save and reload", () => {
    const src = buildXfaPdf(sampleXfa);
    expect(detectXfaInPdf(src)).toBe(true);

    const saved = saveXfaValuesToPdf(src, {
      applicant: "이영희",
      department: "PDF 엔진팀",
      amount: "2400000",
    });
    expect(saved.updatedObjectNumber).toBe(5);
    expect(detectXfaInPdf(saved.bytes)).toBe(true);

    const reloadedXml = extractXfaXmlFromPdf(saved.bytes);
    expect(reloadedXml).not.toBeNull();
    const parsed = parseXfaXml(reloadedXml ?? "");
    expect(parsed.isXfa).toBe(true);
    const byName = Object.fromEntries(parsed.fields.map((f) => [f.name, f.value]));
    expect(byName.applicant).toBe("이영희");
    expect(byName.department).toBe("PDF 엔진팀");
    expect(byName.amount).toBe("2400000");
  });
});

describe("XFA datasets namespaces (#4199)", () => {
  const namespace = "http://www.xfa.org/schema/xfa-data/1.0/";

  it.each(["xfa", "d"])(
    "loads and updates one %s datasets packet without adding another",
    (prefix) => {
      const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" xmlns:${prefix}="${namespace}">
      <${prefix}:datasets><${prefix}:data><a>Old</a></${prefix}:data></${prefix}:datasets>
    </xdp:xdp>`;
      const before = buildXfaPdf(xml);
      expect(parseXfaXml(extractXfaXmlFromPdf(before) ?? "")).toMatchObject({
        isXfa: true,
        fields: [{ name: "a", value: "Old" }],
      });

      const saved = saveXfaValuesToPdf(before, { a: "New & ready" });
      const reloaded = extractXfaXmlFromPdf(saved.bytes);
      expect(reloaded).toBe(xml.replace(">Old<", ">New &amp; ready<"));
      expect(parseXfaXml(reloaded ?? "")).toMatchObject({
        isXfa: true,
        fields: [{ name: "a", value: "New & ready" }],
      });
    },
  );

  it("resolves declarations on the element and ignores foreign QNames and lexical decoys", () => {
    const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" xmlns:xfa="urn:foreign">
      <xfa:data><a>Foreign</a></xfa:data>
      <unrelated note="xmlns:fake='${namespace}'"><data><a>Other</a></data></unrelated>
      <!-- <d:data xmlns:d="${namespace}"><a>Comment</a></d:data> -->
      <![CDATA[<d:data xmlns:d="${namespace}"><a>CDATA</a></d:data>]]>
      <d:datasets xmlns:d="${namespace}">
        <d:data xmlns:d="urn:shadowed"><a>Shadowed</a></d:data>
        <alias:data xmlns:alias="${namespace}"><a>Old</a></alias:data >
      </d:datasets>
    </xdp:xdp>`;
    expect(parseXfaXml(xml).fields).toMatchObject([{ name: "a", value: "Old" }]);
    expect(updateXfaDatasetsXml(xml, { a: "New" })).toBe(xml.replace(">Old<", ">New<"));
  });

  it("accepts a default namespace and preserves a self-closing block's declaration", () => {
    const xml = `<datasets xmlns="${namespace}"><data keep="attribute"/></datasets>`;
    const updated = updateXfaDatasetsXml(xml, { a: "New" });
    expect(updated).toBe(
      `<datasets xmlns="${namespace}"><data keep="attribute"><a>New</a></data></datasets>`,
    );
    expect(parseXfaXml(updated)).toMatchObject({
      isXfa: true,
      fields: [{ name: "a", value: "New" }],
    });
  });

  it("does not classify malformed unqualified data without an XFA marker as XFA", () => {
    expect(parseXfaXml("<document><data><a>unfinished")).toEqual({ isXfa: false, fields: [] });
  });

  it("keeps supporting data without a namespace in a legacy XFA packet", () => {
    const xml =
      '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template/><data><a>Old</a></data></xdp:xdp>';
    expect(parseXfaXml(xml).fields).toMatchObject([{ name: "a", value: "Old" }]);
    expect(updateXfaDatasetsXml(xml, { a: "New" })).toBe(xml.replace(">Old<", ">New<"));
  });
});

describe("XFA close tag whitespace during incremental save (#4202)", () => {
  it.each(["   ", "\t", "\n", " \t\r\n "])(
    "retains the dataset closing tag and adjacent field with whitespace %j",
    (whitespace) => {
      const xml = `<xfa:datasets><xfa:data><a>O</a><b>Neighbor</b></xfa:data${whitespace}></xfa:datasets>`;
      const { bytes, updatedXml } = saveXfaValuesToPdf(buildXfaPdf(xml), { a: "N" });
      const expected = xml.replace(">O<", ">N<");
      expect(updatedXml).toBe(expected);
      expect(extractXfaXmlFromPdf(bytes)).toBe(expected);
      expect(parseXfaXml(updatedXml).fields).toMatchObject([
        { name: "a", value: "N" },
        { name: "b", value: "Neighbor" },
      ]);
    },
  );

  it.each(["   ", "\t", "\n", " \t\r\n "])(
    "updates a paired leaf with whitespace %j without altering either end tag",
    (whitespace) => {
      const xml = `<xfa:datasets><xfa:data><a keep="yes">O</a${whitespace}><b><![CDATA[<&lt;]]></b></xfa:data${whitespace}></xfa:datasets>`;
      const { bytes, updatedXml } = saveXfaValuesToPdf(buildXfaPdf(xml), { a: "N" });
      const expected = xml.replace(">O<", ">N<");
      expect(updatedXml).toBe(expected);
      const extracted = extractXfaXmlFromPdf(bytes);
      expect(extracted).toBe(expected);
      expect(parseXfaXml(extracted ?? "").fields).toMatchObject([
        { name: "a", value: "N" },
        { name: "b", value: "<&lt;" },
      ]);
    },
  );
});

describe("XFA datasets insertion in an XDP packet (#4201)", () => {
  const xdpNamespace = "http://ns.adobe.com/xdp/";
  const xfaNamespace = "http://www.xfa.org/schema/xfa-data/1.0/";
  const inserted = `<xfa:datasets xmlns:xfa="${xfaNamespace}"><xfa:data><a>N</a></xfa:data></xfa:datasets>`;

  it("stores data in the XDP root instead of a decoy in a comment", () => {
    const prefix = `<xdp:xdp xmlns:xdp="${xdpNamespace}"><!-- </xdp:xdp> -->`;
    const close = "</xdp:xdp>";
    const saved = saveXfaValuesToPdf(buildXfaPdf(prefix + close), { a: "N" });
    const extracted = extractXfaXmlFromPdf(saved.bytes);
    expect(extracted).toBe(prefix + inserted + close);
    expect(parseXfaXml(extracted ?? "").fields).toMatchObject([{ name: "a", value: "N" }]);
  });

  it.each(["pkg", ""])(
    "keeps the root QName and actual close in an XDP packet with prefix %j",
    (prefix) => {
      const name = prefix ? `${prefix}:xdp` : "xdp";
      const declaration = prefix ? `xmlns:${prefix}` : "xmlns";
      const start = `<${name} ${declaration}="${xdpNamespace}"><![CDATA[</xdp:xdp>]]><${name}/><${name}></${name}>`;
      const end = `</${name} \t\n ><!-- after root -->`;
      const saved = saveXfaValuesToPdf(buildXfaPdf(start + end), { a: "N" });
      const extracted = extractXfaXmlFromPdf(saved.bytes);
      expect(extracted).toBe(start + inserted + end);
      expect(parseXfaXml(extracted ?? "").fields).toMatchObject([{ name: "a", value: "N" }]);
    },
  );

  it("keeps rejecting a packet with a mismatched closing tag", () => {
    const xml = `<xdp:xdp xmlns:xdp="${xdpNamespace}"><template></xdp:xdp>`;
    expect(() => saveXfaValuesToPdf(buildXfaPdf(xml), { a: "N" })).toThrow(
      /Mismatched XML closing tag/,
    );
  });
});

describe("XFA authored dataset whitespace (#4204)", () => {
  it.each(["  Hi  ", " \t\r\n ", "\u00a0", ""])(
    "roundtrips exactly the saved text value %j",
    (value) => {
      const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">
        <template><field name="a"><value><text>Default</text></value></field></template>
        <xfa:datasets><xfa:data><a>Old</a></xfa:data></xfa:datasets>
      </xdp:xdp>`;
      const saved = saveXfaValuesToPdf(buildXfaPdf(xml), { a: value });
      const reloaded = extractXfaXmlFromPdf(saved.bytes);
      expect(reloaded).toBe(saved.updatedXml);
      expect(parseXfaXml(reloaded ?? "").fields).toMatchObject([{ name: "a", value }]);
    },
  );

  it("keeps authored whitespace-only text while formatting and empty elements stay empty", () => {
    const template = ["preserved", "layout", "empty", "self", "cdata", "reference"]
      .map((name) => `<field name="${name}"><value><text>Default</text></value></field>`)
      .join("");
    const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" xml:space="preserve">
      <template>${template}<field name="numeric"><ui><numericEdit/></ui></field></template>
      <xfa:datasets><xfa:data>
        <preserved>  </preserved>
        <layout xml:space="default">
        </layout>
        <empty></empty><self/>
        <cdata xml:space="default"><![CDATA[ \t ]]></cdata>
        <reference xml:space="default">&#32;&#x9;</reference>
        <numeric>  42  </numeric>
      </xfa:data></xfa:datasets>
    </xdp:xdp>`;
    expect(parseXfaXml(xml).fields.map(({ name, value }) => [name, value])).toEqual([
      ["preserved", "  "],
      ["layout", ""],
      ["empty", ""],
      ["self", ""],
      ["cdata", " \t "],
      ["reference", " \t"],
      ["numeric", "42"],
    ]);
  });

  it("does not turn group indentation or a lookalike xml:space attribute into a value", () => {
    const xml = `<xfa:datasets><xfa:data>
      <group>
        <text>  Hi  </text>
        <indent note="xml:space='preserve'">
        </indent>
      </group>
    </xfa:data></xfa:datasets>`;
    expect(parseXfaXml(xml).fields).toMatchObject([{ name: "text", value: "  Hi  " }]);
  });
});
