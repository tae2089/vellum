import { describe, expect, it, vi } from "vitest";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo } from "../src/types.js";

const bytes = new Uint8Array([1]);

function adapter(id: string, mimeType = "application/pdf") {
  const doc: DocumentInfo = {
    title: id,
    mimeType,
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 300, height: 400, rotation: 0 }],
    outline: [],
  };
  return {
    id,
    canHandle: () => true,
    load: vi.fn<DocumentAdapter["load"]>().mockResolvedValue(doc),
    renderPage: vi.fn<DocumentAdapter["renderPage"]>(),
    dispose: vi.fn(),
  } satisfies DocumentAdapter;
}

describe("VellumEngine.supportsRedaction (#1613)", () => {
  it("tracks custom adapter changes even for the same MIME type", async () => {
    const applyRedactions = vi.fn<NonNullable<DocumentAdapter["applyRedactions"]>>();
    const engine = new VellumEngine({ adapters: [{ ...adapter("editable"), applyRedactions }] });
    expect(engine.supportsRedaction()).toBe(false);
    const opening = engine.load(bytes);
    expect(engine.supportsRedaction()).toBe(false);
    await opening;
    expect(engine.supportsRedaction()).toBe(true);

    engine.registerAdapter(adapter("preview"));
    expect(engine.supportsRedaction()).toBe(true);
    const switching = engine.load(bytes);
    expect(engine.getState()).toMatchObject({ loading: true, loaded: true });
    expect(engine.supportsRedaction()).toBe(false);
    await switching;
    expect(engine.supportsRedaction()).toBe(false);
    expect(applyRedactions).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("uses the underlying lazy adapter and clears support on clear and dispose", async () => {
    const implementation = {
      ...adapter("custom", "application/test"),
      applyRedactions: vi.fn<NonNullable<DocumentAdapter["applyRedactions"]>>(),
    };
    const lazy = new LazyDocumentAdapter({
      id: "lazy",
      match: () => true,
      loadAdapter: async () => implementation,
    });
    const engine = new VellumEngine({ adapters: [lazy] });
    await engine.load(bytes);
    expect(engine.supportsRedaction()).toBe(true);
    engine.clear();
    expect(engine.supportsRedaction()).toBe(false);
    await engine.load(bytes);
    expect(engine.supportsRedaction()).toBe(true);
    engine.dispose();
    expect(engine.supportsRedaction()).toBe(false);
    expect(implementation.applyRedactions).not.toHaveBeenCalled();
  });

  it("restores the previous capability only after a failed replacement has settled", async () => {
    const editable = {
      ...adapter("editable"),
      applyRedactions: vi.fn<NonNullable<DocumentAdapter["applyRedactions"]>>(),
    };
    const error = new VellumError("DOCUMENT_OPEN_FAILED", "Failed to open");
    editable.load.mockRejectedValueOnce(error);
    const engine = new VellumEngine({ adapters: [editable] });
    await expect(engine.load(bytes)).rejects.toBe(error);
    expect(engine.supportsRedaction()).toBe(false);
    const original = await engine.load(bytes);
    const replacement = adapter("replacement");
    replacement.load.mockRejectedValueOnce(error);
    engine.registerAdapter(replacement);
    const switching = engine.load(bytes);
    expect(engine.supportsRedaction()).toBe(false);
    await expect(switching).rejects.toBe(error);
    expect(engine.getState().document).toBe(original);
    expect(engine.supportsRedaction()).toBe(true);
    engine.dispose();
  });
});
