import type { PdfAttachment } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  renderAttachmentList,
  triggerAttachmentDownload,
} from "../src/components/attachment-panel.js";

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

  it("keeps PDF and CSV names distinct in the list and in the download attribute (#1372)", () => {
    const items: PdfAttachment[] = [".pdf", ".csv"].map((suffix, i) => ({
      id: `att-${i}`,
      fileName: `${"a".repeat(121)}\u202E${suffix}`,
      mimeType: i === 0 ? "application/pdf" : "text/csv",
      size: 1,
      description: "",
      data: new Uint8Array([1]),
      compressed: false,
    }));
    const html = renderToString(renderAttachmentList(items, () => undefined));
    const names: string[] = [];
    vi.useFakeTimers();
    vi.stubGlobal("document", {
      createElement: () => ({
        style: {},
        download: "",
        click() {
          names.push(this.download);
        },
      }),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });
    try {
      for (const item of items) expect(triggerAttachmentDownload(item)).toBe(true);
      const base = `${"a".repeat(115)}…`;
      expect(names).toEqual([`${base}.pdf`, `${base}.csv`]);
      expect(html).not.toContain("\u202E");
      for (const name of names) {
        expect(html).toContain(`title=${name}`);
        expect(html).toContain(`aria-label="Download ${name}"`);
        expect(html).toContain(`data-ext=${name.slice(-4)}`);
      }
    } finally {
      vi.runAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
