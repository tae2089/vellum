import { describe, expect, it } from "vitest";
import { VellumHwpEditorElement } from "../src/components/hwp-editor.js";

describe("Phase 42: <vellum-hwp-editor>", () => {
  it("exports standalone HWP/HWPX editor custom element class", () => {
    expect(typeof VellumHwpEditorElement).toBe("function");
    const el = new VellumHwpEditorElement();
    expect(el.locale).toBe("ko");
    expect(el.contentLossWarnings).toEqual([]);
  });
});
