import { describe, expect, it } from "vitest";
import { DEFAULT_FILE_ACCEPT, mergeFileAccept } from "../src/components/viewer-toolbar.js";

describe("Batch 17b file picker accept (#611)", () => {
  it("includes email and TIFF formats in DEFAULT_FILE_ACCEPT", () => {
    for (const token of [".eml", ".msg", ".tif", ".tiff", "image/tiff"]) {
      expect(DEFAULT_FILE_ACCEPT).toContain(token);
    }
  });

  it("returns DEFAULT_FILE_ACCEPT when extra accept is empty or whitespace", () => {
    expect(mergeFileAccept()).toBe(DEFAULT_FILE_ACCEPT);
    expect(mergeFileAccept("")).toBe(DEFAULT_FILE_ACCEPT);
    expect(mergeFileAccept("   ")).toBe(DEFAULT_FILE_ACCEPT);
  });

  it("merges custom accept tokens without duplicating existing entries", () => {
    const merged = mergeFileAccept(".dxf, .dcm, .EML, image/tiff, .pdf");
    const tokens = merged.split(",");
    expect(tokens).toContain(".dxf");
    expect(tokens).toContain(".dcm");
    expect(tokens.filter((t) => t.toLowerCase() === ".eml")).toHaveLength(1);
    expect(tokens.filter((t) => t.toLowerCase() === "image/tiff")).toHaveLength(1);
    expect(tokens.filter((t) => t.toLowerCase() === ".pdf")).toHaveLength(1);
  });
});
