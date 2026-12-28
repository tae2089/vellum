import { describe, expect, it } from "vitest";
import { parseTableStyleCatalog } from "../../src/adapters/xlsx/xlsx-table-styles.js";

describe("#2495 custom pivot style parts", () => {
  it("keeps subtotal elements and the default pivot style name", () => {
    const names = ["first", "second", "third"].flatMap((l) => [
      `${l}SubtotalRow`,
      `${l}SubtotalColumn`,
    ]);
    const catalog = parseTableStyleCatalog(
      `<tableStyles defaultPivotStyle="Mine &amp; yours"><tableStyle name="p">${names.map((type) => `<tableStyleElement type="${type}" dxfId="0"/>`).join("")}</tableStyle></tableStyles>`,
      [{ bold: true }],
      undefined,
    );
    expect(Object.keys(catalog.custom.get("p")?.elements ?? {})).toEqual(names);
    expect(catalog).toMatchObject({ defaultPivotName: "Mine & yours" });
  });
});
