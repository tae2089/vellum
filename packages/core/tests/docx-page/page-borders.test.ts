import { describe, expect, it } from "vitest";
import { markPageBorders, pageBorderPlan } from "../../src/adapters/docx/docx-page/page-borders.js";
import { DEFAULT_PAGE_SETUP, type DocxPageSetup } from "../../src/adapters/docx/docx-types.js";

const edge = { color: "#000000", sizePt: 1 };
function plan(attrs: string, top: string, pageNumber = 1) {
  const setup: DocxPageSetup = {
    ...DEFAULT_PAGE_SETUP,
    pageBorders: { top: edge, bottom: edge, left: edge, right: edge },
  };
  markPageBorders([
    { pageSetup: setup, sectPrXml: `<w:pgBorders ${attrs}><w:top ${top}/></w:pgBorders>` },
  ]);
  return pageBorderPlan(setup, 595, 842, pageNumber);
}

describe("#2509 page border settings", () => {
  it("offsets from the page or the text", () => {
    expect(plan('w:offsetFrom="page"', 'w:val="single" w:space="24"')?.top.from).toEqual([12, 24]);
    expect(plan('w:offsetFrom="text"', 'w:val="single" w:space="4"')?.top.from[1]).toBe(50);
  });

  it("keeps line styles and shows only the chosen pages", () => {
    expect(plan("", 'w:val="dashed"')?.top.style).toBe("dashed");
    expect(plan("", 'w:val="double"')?.top.style).toBe("double");
    expect(plan('w:display="firstPage"', 'w:val="single"', 2)).toBeUndefined();
    expect(plan('w:display="notFirstPage"', 'w:val="single"', 1)).toBeUndefined();
    expect(plan('w:display="notFirstPage"', 'w:val="single"', 2)).toBeDefined();
  });
});
