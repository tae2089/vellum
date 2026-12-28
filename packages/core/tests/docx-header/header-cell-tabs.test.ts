import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const r = (content: string) => `<w:r>${content}</w:r>`;
const t = (text: string) => `<w:t>${text}</w:t>`;
const header = (first: string, pPr = "") =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p>${pPr}${first}</w:p></w:tc><w:tc><w:p>${r(t("next"))}</w:p></w:tc></w:tr></w:tbl>`;

function lines(xml: string) {
  const entry = extractHeaderFooterEntry(xml);
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  const [page] = layoutDocxDocument(parsedDocx(["body"], { headers })).pages;
  return page?.headerFooter ?? [];
}

describe("DOCX tab inside a header table cell #3709", () => {
  it("moves within its cell and leaves the next cell alone", () => {
    const laid = lines(header(r(`<w:tab/>${t("100.25")}`)));
    expect(laid).toHaveLength(1);
    const [value, next] = laid[0]?.runs ?? [];
    expect(value?.text.trim()).toBe("100.25");
    expect(next?.text).toBe("next");
    expect(next?.x).toBeCloseTo(155.4, 1);
  });

  it("reaches a right tab of the paragraph without leaving the cell", () => {
    const pPr = '<w:pPr><w:tabs><w:tab w:val="right" w:pos="2700"/></w:tabs></w:pPr>';
    const laid = lines(header(r(t("A")) + r(`<w:tab/>${t("end")}`), pPr));
    expect(laid).toHaveLength(1);
    const end = laid[0]?.runs.find((run) => run.text.includes("end"));
    const right = (end?.x ?? 0) + (end?.width ?? 0);
    expect(right).toBeGreaterThan(130);
    expect(right).toBeLessThanOrEqual(5.4 + 135.01);
  });
});
