import { describe, expect, it } from "vitest";
import { VellumSandboxedViewerElement } from "../src/components/sandboxed-viewer.js";

describe("Phase 41: <vellum-sandboxed-viewer>", () => {
  it("exports the custom element class for separate-origin iframe isolation", () => {
    expect(typeof VellumSandboxedViewerElement).toBe("function");
    expect(VellumSandboxedViewerElement.prototype.loadDocumentBytes).toBeDefined();
    expect(VellumSandboxedViewerElement.prototype.requestSaveDocument).toBeDefined();
    expect(VellumSandboxedViewerElement.prototype.requestPrint).toBeDefined();
  });
});
