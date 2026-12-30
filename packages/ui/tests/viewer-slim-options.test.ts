import { describe, expect, it } from "vitest";
import { mergeViewerLoadOptions } from "../src/controllers/viewer-load-helper.js";
import { VellumViewerElement } from "../src/viewer.js";

describe("@vellum-sdk/ui/viewer slim entrypoint and load options", () => {
  it("exports VellumViewerElement from the viewer-only entrypoint", () => {
    expect(VellumViewerElement).toBeDefined();
    expect(typeof VellumViewerElement).toBe("function");
  });

  it("applies element maxDocumentBytes when per-load option is omitted", () => {
    const cap = 256 * 1024 * 1024;
    expect(mergeViewerLoadOptions(cap, undefined)).toEqual({ maxDocumentBytes: cap });
    expect(mergeViewerLoadOptions(cap, { password: "pw" })).toEqual({
      password: "pw",
      maxDocumentBytes: cap,
    });
    expect(mergeViewerLoadOptions(cap, { maxDocumentBytes: 1024 })).toEqual({
      maxDocumentBytes: 1024,
    });
    expect(mergeViewerLoadOptions(undefined, undefined)).toBeUndefined();
  });
});
