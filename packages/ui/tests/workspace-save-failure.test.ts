import type { Annotation, DocumentSource } from "@vellum-sdk/core";
import { VellumError } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  captureTabSnapshot,
  restoreTabAnnotations,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

const pdf = "application/pdf";
const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const original = new Uint8Array([1, 2, 3]);
const edited = new Uint8Array([4, 5, 6]);
const viewport = { currentPage: 2, zoom: 1.5, rotation: 90 };

function note(id: string): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.2, width: 0.1, height: 0.1 },
    color: { r: 0, g: 0, b: 0, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "note", contents: id },
  };
}

function pane(mimeType = pdf, dirty = true) {
  const file = new File([original], mimeType === pdf ? "sample.pdf" : "sample.docx", {
    type: mimeType,
  });
  const saveDocument = vi.fn<VellumViewerElement["saveDocument"]>().mockResolvedValue(edited);
  const listAnnotations = vi.fn(async (): Promise<Annotation[]> => []);
  const addAnnotation = vi.fn(async (annotation: Annotation) => annotation.id);
  const syncAnnotations = vi.fn(async () => {});
  const engine = {
    getState: () => ({ ...viewport, loaded: true, document: { mimeType } }),
    isDocumentDirty: () => dirty,
    listAnnotations,
    addAnnotation,
  };
  const viewer = {
    getEngine: () => engine,
    getLastLoadedOptions: () => ({ password: "synthetic-test-value" }),
    saveDocument,
    syncAnnotations,
  } as unknown as VellumViewerElement;
  const onProblem = vi.fn();
  return { viewer, file, saveDocument, listAnnotations, addAnnotation, syncAnnotations, onProblem };
}

async function expectFile(source: DocumentSource | null, file: File, bytes: Uint8Array) {
  expect(source).toBeInstanceOf(File);
  expect(source).toMatchObject({ name: file.name, type: file.type });
  expect(new Uint8Array(await (source as File).arrayBuffer())).toEqual(bytes);
}

describe("Workspace tab capture failures (#1383)", () => {
  it("keeps the original PDF, password, viewport and independent annotations if saving fails", async () => {
    const { viewer, file, saveDocument, listAnnotations, onProblem } = pane();
    const annotation = note("retained");
    listAnnotations.mockResolvedValue([annotation]);
    saveDocument.mockRejectedValue(new Error("Synthetic save failure"));

    const saved = await captureTabSnapshot(viewer, file, "Tab", onProblem);

    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(onProblem.mock.calls).toEqual([["save"]]);
    await expectFile(saved.source, file, original);
    expect(saved).toMatchObject({ ...viewport, password: "synthetic-test-value" });
    expect(saved.annotations).toEqual([annotation]);
    expect(saved.annotations[0].kind).not.toBe(annotation.kind);
  });

  it("keeps the edited PDF if annotation lookup fails", async () => {
    const { viewer, file, listAnnotations, onProblem } = pane();
    listAnnotations.mockRejectedValue(new Error("Synthetic lookup failure"));

    const saved = await captureTabSnapshot(viewer, file, "Tab", onProblem);

    await expectFile(saved.source, file, edited);
    expect(saved.annotations).toEqual([]);
    expect(onProblem.mock.calls).toEqual([["capture-annotations"]]);
  });

  it.each([
    { mimeType: docx, dirty: true },
    { mimeType: pdf, dirty: false },
  ])(
    "preserves $mimeType without a save or warning when dirty=$dirty",
    async ({ mimeType, dirty }) => {
      const { viewer, file, saveDocument, onProblem } = pane(mimeType, dirty);

      const saved = await captureTabSnapshot(viewer, file, "Tab", onProblem);

      await expectFile(saved.source, file, original);
      expect(saveDocument).not.toHaveBeenCalled();
      expect(onProblem).not.toHaveBeenCalled();
    },
  );

  it.each(["succeeds", "fails"])(
    "reports only a final failure when a signed PDF retry %s",
    async (result) => {
      const { viewer, file, saveDocument, onProblem } = pane();
      saveDocument.mockRejectedValueOnce(
        new VellumError("PAGE_OPERATION_FAILED", "Pass allowBreakingSignatures: true to proceed.", {
          details: { requiresAllowBreakingSignatures: "true" },
        }),
      );
      if (result === "fails")
        saveDocument.mockRejectedValueOnce(new Error("Synthetic retry failure"));

      const saved = await captureTabSnapshot(viewer, file, "Tab", onProblem);

      expect(saveDocument).toHaveBeenCalledTimes(2);
      expect(saveDocument.mock.calls[0][0]?.allowBreakingSignatures).toBeUndefined();
      expect(saveDocument).toHaveBeenNthCalledWith(2, { allowBreakingSignatures: true });
      expect(onProblem.mock.calls).toEqual(result === "fails" ? [["save"]] : []);
      await expectFile(saved.source, file, result === "fails" ? original : edited);
    },
  );

  it("reports an unreadable fallback file separately from a save failure", async () => {
    const { viewer, file, saveDocument, onProblem } = pane(pdf, false);
    vi.spyOn(file, "arrayBuffer").mockRejectedValueOnce(new Error("Synthetic read failure"));

    await captureTabSnapshot(viewer, file, "Tab", onProblem);

    expect(saveDocument).not.toHaveBeenCalled();
    expect(onProblem.mock.calls).toEqual([["source"]]);
  });
});

describe("Workspace annotation restoration failures (#1383)", () => {
  const notes = [note("first"), note("middle"), note("last")];

  it("continues after a failed annotation and syncs the successful ones without claiming full restoration", async () => {
    const { viewer, addAnnotation, syncAnnotations, onProblem } = pane();
    const restored: string[] = [];
    addAnnotation.mockImplementation(async ({ id }) => {
      if (id === "middle") throw new Error("Synthetic add failure");
      restored.push(id);
      return id;
    });

    const complete = await restoreTabAnnotations(viewer, notes, () => true, onProblem);

    expect(complete).toBe(false);
    expect(restored).toEqual(["first", "last"]);
    expect(syncAnnotations).toHaveBeenCalledTimes(1);
    expect(onProblem.mock.calls).toEqual([["restore-annotations"]]);
  });

  it("stops without reporting a late failure after the tab changes", async () => {
    const { viewer, addAnnotation, syncAnnotations, onProblem } = pane();
    let active = true;
    addAnnotation.mockImplementationOnce(async () => {
      active = false;
      throw new Error("Failure from the previous tab");
    });

    const complete = await restoreTabAnnotations(viewer, notes, () => active, onProblem);

    expect(complete).toBe(false);
    expect(addAnnotation).toHaveBeenCalledTimes(1);
    expect(syncAnnotations).not.toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();
  });

  it("skips existing notes and restores the others without a warning", async () => {
    const { viewer, listAnnotations, addAnnotation, syncAnnotations, onProblem } = pane();
    listAnnotations.mockResolvedValue([notes[1]]);

    const complete = await restoreTabAnnotations(viewer, notes, () => true, onProblem);

    expect(complete).toBe(true);
    expect(addAnnotation.mock.calls.map(([annotation]) => annotation.id)).toEqual([
      "first",
      "last",
    ]);
    expect(syncAnnotations).toHaveBeenCalledTimes(1);
    expect(onProblem).not.toHaveBeenCalled();
  });
});
