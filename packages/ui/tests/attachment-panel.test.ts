import type { PdfAttachment } from "@vellum/core";
import { describe, expect, it } from "vitest";
import { renderAttachmentList } from "../src/components/attachment-panel.js";

function renderToString(tpl: unknown): string {
  if (!tpl || typeof tpl !== "object" || !("strings" in tpl) || !("values" in tpl)) return "";
  const { strings, values } = tpl as { strings: readonly string[]; values: unknown[] };
  let out = "";
  for (let i = 0; i < strings.length; i++) {
    out += strings[i] ?? "";
    const val = values[i];
    if (Array.isArray(val)) out += val.map(renderToString).join("");
    else if (val && typeof val === "object" && "strings" in val) out += renderToString(val);
    else if (val !== undefined && val !== null && typeof val !== "symbol") out += String(val);
  }
  return out;
}

describe("attachment-panel", () => {
  it("renders empty state when no attachments exist", () => {
    expect(renderToString(renderAttachmentList([], () => undefined))).toContain(
      "No embedded files found",
    );
  });

  it("renders attachment metadata and download button", () => {
    const items: PdfAttachment[] = [
      {
        id: "att-11",
        fileName: "budget.csv",
        mimeType: "text/csv",
        size: 2048,
        description: "Q4 numbers",
        data: new Uint8Array([1, 2, 3]),
        compressed: false,
      },
    ];
    const html = renderToString(renderAttachmentList(items, () => undefined));
    expect(html).toContain("budget.csv");
    expect(html).toContain("2.0 KB");
    expect(html).toContain("Q4 numbers");
    expect(html).toContain("Download");
  });
});
