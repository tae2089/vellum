import { describe, expect, it } from "vitest";
import { OFFICE_MAX_XML_DEPTH } from "../src/adapters/office-limits.js";
import { readOfficeDirectChildren } from "../src/adapters/office-xml-children.js";

describe("readOfficeDirectChildren (#4301)", () => {
  it("returns paired and self-closing siblings in order, without nested matches", () => {
    const first = '<c:item note="quoted > value"/>';
    const second = "<c:item><c:item>inner</c:item></c:item>";
    const third = "<a:other/>";
    const xml = `<!-- <c:item/> --><![CDATA[<c:item/>]]>${first}${second}${third}`;
    expect(readOfficeDirectChildren(xml)).toMatchObject([
      { tag: "c:item", attrs: ' note="quoted > value"', body: "", full: first, selfClosing: true },
      {
        tag: "c:item",
        attrs: "",
        body: "<c:item>inner</c:item>",
        full: second,
        selfClosing: false,
      },
      { tag: "a:other", attrs: "", body: "", full: third, selfClosing: true },
    ]);
  });

  it("counts valid Unicode extension names in the parent depth", () => {
    const xml = "<ext:拡張><c:item/></ext:拡張><𐐀:element><c:item/></𐐀:element><c:item/>";
    expect(readOfficeDirectChildren(xml).map(({ tag }) => tag)).toEqual([
      "ext:拡張",
      "𐐀:element",
      "c:item",
    ]);
  });

  it("enforces the shared depth limit even within ignored descendant elements", () => {
    const nested = (levels: number) =>
      `${"<wrapper>".repeat(levels)}<leaf/>${"</wrapper>".repeat(levels)}`;
    expect(readOfficeDirectChildren(nested(OFFICE_MAX_XML_DEPTH - 1))).toHaveLength(1);
    expect(() => readOfficeDirectChildren(nested(OFFICE_MAX_XML_DEPTH))).toThrow(
      /XML nesting depth/,
    );
  });

  it("does not return a nested element as a child after a mismatched close", () => {
    expect(readOfficeDirectChildren("<good/><outer></wrong><c:item/></outer>")).toMatchObject([
      { tag: "good", selfClosing: true },
    ]);
  });
});
