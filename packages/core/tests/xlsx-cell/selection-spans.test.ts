import { describe, expect, it } from "vitest";
import { renderTextLayer } from "../../../ui/src/components/text-layer.js";

const span = (text: string) => ({
  text,
  rect: { left: 0, top: 0, width: 0.5, height: 0.1 },
  fontSize: 10,
  charStart: 0,
  charEnd: text.length,
});

/** Every string the template would put on the page. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  const values = (value as { values?: unknown[] } | null)?.values;
  return values ? values.flatMap(texts) : [];
}

describe("#2878 the selectable text layer", () => {
  const content = { pageIndex: 0, pageWidth: 100, pageHeight: 100, fullText: "a" };

  it("follows selectionSpans when a document provides them", () => {
    const drawn = { ...content, spans: [span("boxed")], selectionSpans: [span("drawn")] };
    const rendered = texts(renderTextLayer(drawn, 1, 0));
    expect(rendered).toContain("drawn");
    expect(rendered).not.toContain("boxed");
  });
  it("uses spans otherwise", () => {
    expect(texts(renderTextLayer({ ...content, spans: [span("boxed")] }, 1, 0))).toContain("boxed");
  });
});
