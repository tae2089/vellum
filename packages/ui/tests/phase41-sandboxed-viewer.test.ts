import { VellumError } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumSandboxedViewerElement } from "../src/components/sandboxed-viewer.js";

describe("Phase 41: <vellum-sandboxed-viewer>", () => {
  it("exports the custom element class for separate-origin iframe isolation", () => {
    expect(typeof VellumSandboxedViewerElement).toBe("function");
    expect(VellumSandboxedViewerElement.prototype.loadDocumentBytes).toBeDefined();
    expect(VellumSandboxedViewerElement.prototype.requestSaveDocument).toBeDefined();
    expect(VellumSandboxedViewerElement.prototype.requestPrint).toBeDefined();
  });

  it("rejects legacy true locally and never sends a scrub option for normal saves", async () => {
    const viewer = new VellumSandboxedViewerElement();
    const bytes = new Uint8Array([1]);
    const enqueue = vi
      .spyOn(
        viewer as unknown as {
          enqueue(message: object, save: { resolve: (value: Uint8Array) => void }): void;
        },
        "enqueue",
      )
      .mockImplementation((_, save) => save.resolve(bytes));
    const legacySave = (flag: boolean) => Reflect.apply(viewer.requestSaveDocument, viewer, [flag]);
    const denied = legacySave(true);
    await expect(denied).rejects.toBeInstanceOf(VellumError);
    await expect(denied).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    expect(enqueue).not.toHaveBeenCalled();
    await expect(viewer.requestSaveDocument()).resolves.toBe(bytes);
    await expect(legacySave(false)).resolves.toBe(bytes);
    expect(enqueue).toHaveBeenCalledTimes(2);
    for (const [message] of enqueue.mock.calls) {
      expect(message).toEqual({
        channel: "vellum-sandbox",
        version: 1,
        type: "save-document",
        requestId: expect.any(String),
      });
    }
  });
});
