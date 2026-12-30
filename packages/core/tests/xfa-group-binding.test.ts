import { describe, expect, it } from "vitest";
import { parseXfaXml } from "../src/xfa-parser.js";

function section(name: string, caption: string, defaultValue = ""): string {
  return `<subform name="${name}"><field name="price">
    <caption><value><text>${caption}</text></value></caption>
    <value><text>${defaultValue}</text></value>
  </field></subform>`;
}

function parse(template: string, data: string) {
  return parseXfaXml(
    `<template>${template}</template><xfa:datasets><xfa:data>${data}</xfa:data></xfa:datasets>`,
  );
}

describe("XFA dataset binding across same-named fields (#4198)", () => {
  it.each([
    ["billing first", false, "250"],
    ["shipping first", true, "250"],
    ["empty shipping default", true, ""],
  ])(
    "keeps an explicitly bound value in billing with %s",
    (_title, shippingFirst, defaultValue) => {
      const billing = section("billing", "Billing price");
      const shipping = section("shipping", "Shipping price", defaultValue);
      const template = shippingFirst ? shipping + billing : billing + shipping;
      const result = parse(template, "<wrapper><billing><price>100</price></billing></wrapper>");
      expect(result.fields.map(({ caption, value }) => [caption, value])).toEqual(
        shippingFirst
          ? [
              ["Shipping price", defaultValue],
              ["Billing price", "100"],
            ]
          : [
              ["Billing price", "100"],
              ["Shipping price", defaultValue],
            ],
      );
    },
  );

  it("retains unmatched dataset values without assigning them to named groups", () => {
    const template =
      section("billing", "Billing price", "70") + section("shipping", "Shipping price");
    const result = parse(template, "<other><price>999</price></other>");
    expect(result.fields.map(({ caption, value }) => [caption, value])).toEqual([
      ["Billing price", "70"],
      ["Shipping price", ""],
      ["price", "999"],
    ]);
  });

  it("keeps the unique fallback for a single template field", () => {
    const result = parse(section("billing", "Billing price"), "<other><price>100</price></other>");
    expect(result.fields).toMatchObject([
      { name: "price", caption: "Billing price", value: "100" },
    ]);
  });

  it("expands the matching group across repeated rows without copying a row into shipping", () => {
    const template = `<subform name="row">${section("billing", "Billing price")}</subform>${section("shipping", "Shipping price", "250")}`;
    const data =
      "<row><billing><price>100</price></billing></row><row><billing><price>120</price></billing></row>";
    expect(parse(template, data).fields.map(({ caption, value }) => [caption, value])).toEqual([
      ["Billing price", "100"],
      ["Billing price", "120"],
      ["Shipping price", "250"],
    ]);
  });
});
