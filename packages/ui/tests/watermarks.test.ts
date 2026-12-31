import { type Annotation, getMessages, type PageInfo, type VellumEngine } from "@vellum-sdk/core";
import type { TemplateResult } from "lit";
import { describe, expect, it } from "vitest";
import { renderAddWatermark, renderEditWatermark } from "../src/components/watermark-dialog.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { annotationEdits } from "../src/controllers/annotation-edits.js";
import { insertWatermark } from "../src/controllers/watermarks.js";

const page = (pageIndex: number, extra: Partial<PageInfo> = {}) =>
  ({ pageIndex, width: 600, height: 800, rotation: 0, ...extra }) as PageInfo;

function setup(pages: PageInfo[], currentPage = 1) {
  const added: Annotation[] = [];
  const imported: string[] = [];
  const state = { document: { pages }, currentPage, loading: false };
  const engine = {
    getState: () => state,
    addAnnotation: async (mark: Annotation) => {
      added.push(mark);
      return mark.id;
    },
    importXfdf: async (xml: string) => {
      imported.push(xml);
      return pages.length;
    },
    listAnnotations: async () => added,
    getHistoryState: async () => ({ canUndo: true, canRedo: false }),
  } as unknown as VellumEngine;
  return { engine, added, imported, annotations: new AnnotationController() };
}

const input = { text: " DRAFT ", opacity: 0.4, allPages: false };

describe("insertWatermark (#2569)", () => {
  it("adds the trimmed text to the current page only", async () => {
    const { engine, added, imported, annotations } = setup([page(0), page(1)], 2);
    expect(await insertWatermark(annotations, engine, input)).toBe(true);
    expect(added).toMatchObject([{ pageIndex: 1, kind: { text: "DRAFT", opacity: 0.4 } }]);
    expect(imported).toHaveLength(0);
  });

  it("covers each page in unrotated page space and keeps the author", async () => {
    const pages = [
      page(0),
      page(1, { rotation: 90, width: 800, height: 600 }),
      page(2, { cropBox: [10, 20, 310, 420] }),
    ];
    const { engine, imported, annotations } = setup(pages);
    annotations.permissions = { currentUser: 'A "B" & C' };
    expect(await insertWatermark(annotations, engine, { ...input, allPages: true })).toBe(true);
    const xml = imported.join("");
    expect([...xml.matchAll(/page="(\d)" rect="([^"]+)"/g)].map((m) => m.slice(1))).toEqual([
      ["0", "0,0,600,800"],
      ["1", "0,0,600,800"],
      ["2", "10,20,310,420"],
    ]);
    expect(xml).toContain('title="A &quot;B&quot; &amp; C"');
    expect(new Set(xml.match(/ name="[^"]+"/g)).size).toBe(3);
  });

  it.each([true, false])(
    "adds nothing when creating is not allowed (all pages: %s)",
    async (allPages) => {
      const { engine, added, imported, annotations } = setup([page(0)]);
      annotations.permissions = { readOnly: true };
      expect(await insertWatermark(annotations, engine, { ...input, allPages })).toBe(false);
      expect([...added, ...imported]).toHaveLength(0);
    },
  );

  it("adds nothing for blank text", async () => {
    const { engine, added, annotations } = setup([page(0)]);
    expect(await insertWatermark(annotations, engine, { ...input, text: "  " })).toBe(false);
    expect(added).toHaveLength(0);
  });

  it("applies custom colorHex and clamped rotationDeg on single and all pages", async () => {
    const { engine, added, imported, annotations } = setup([page(0), page(1)], 1);
    expect(
      await insertWatermark(annotations, engine, {
        ...input,
        colorHex: "#2563eb",
        rotationDeg: 220,
      }),
    ).toBe(true);
    expect(added[0]).toMatchObject({
      color: { r: 37, g: 99, b: 235, a: 255 },
      kind: { type: "watermark", text: "DRAFT", opacity: 0.4, rotationDeg: 180 },
    });

    expect(
      await insertWatermark(annotations, engine, {
        ...input,
        allPages: true,
        colorHex: "#2563eb",
        rotationDeg: 45,
      }),
    ).toBe(true);
    expect(imported[0]).toContain('color="#2563eb"');
    expect(imported[0]).toContain('rotation="45"');
  });

  it("updates watermark color and rotationDeg via annotationEdits.setWatermark", async () => {
    const wm: Annotation = {
      id: "wm-1",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      color: { r: 100, g: 116, b: 139, a: 255 },
      author: null,
      createdAt: "2026-01-01T00:00:00Z",
      kind: { type: "watermark", text: "DRAFT", opacity: 0.18, rotationDeg: -35 },
    };
    const updated: Annotation[] = [];
    const doc = { mimeType: "application/pdf", pages: [page(0)] };
    const state = { document: doc, currentPage: 1, loading: false };
    const annotations = new AnnotationController();
    annotations.annotations = [wm];
    annotations.selectedId = wm.id;
    const engine = {
      getState: () => state,
      updateAnnotation: async (next: Annotation) => {
        updated.push(next);
        annotations.annotations = [next];
        return true;
      },
      listAnnotations: async () => annotations.annotations,
      getHistoryState: async () => ({ canUndo: true, canRedo: false }),
    } as unknown as VellumEngine;
    const edits = annotationEdits({ annotations, engine, emitMutation: () => {} });

    expect(await edits.setWatermark(wm, "DRAFT", 0.18, -35, wm.color)).toBe(false);
    expect(updated).toHaveLength(0);

    const nextColor = { r: 220, g: 38, b: 38, a: 255 };
    expect(await edits.setWatermark(wm, "INTERNAL", 0.35, 15, nextColor)).toBe(true);
    expect(updated[0]).toMatchObject({
      color: nextColor,
      kind: { type: "watermark", text: "INTERNAL", opacity: 0.35, rotationDeg: 15 },
    });
  });

  it("renders color and rotation inputs in add and edit watermark dialogs", () => {
    const collectText = (value: unknown): string => {
      if (typeof value === "string") return value;
      if (!value || typeof value !== "object") return "";
      if (Array.isArray(value)) return value.map(collectText).join("");
      const tpl = value as Partial<TemplateResult>;
      if (Array.isArray(tpl.strings) && Array.isArray(tpl.values)) {
        return tpl.strings.join("") + tpl.values.map(collectText).join("");
      }
      return Object.values(value).map(collectText).join("");
    };
    const doc = { mimeType: "application/pdf", pages: [page(0)] } as NonNullable<
      ReturnType<typeof annotationEdits>["document"]
    >;
    const messages = getMessages("ko").ui;
    const addText = collectText(renderAddWatermark(async () => true, doc, messages));
    expect(addText).toContain('name="color"');
    expect(addText).toContain('name="rotation"');
    expect(addText).toContain("#64748b");
    expect(addText).toContain("-35");

    const wm: Annotation = {
      id: "wm-2",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: null,
      createdAt: "2026-01-01T00:00:00Z",
      kind: { type: "watermark", text: "CONF", opacity: 0.25, rotationDeg: 30 },
    };
    const edits = {
      document: doc,
      editable: () => true,
      setWatermark: async () => true,
    } as unknown as ReturnType<typeof annotationEdits>;
    const editText = collectText(renderEditWatermark(edits, wm, messages));
    expect(editText).toContain('name="color"');
    expect(editText).toContain('name="rotation"');
    expect(editText).toContain("#2563eb");
    expect(editText).toContain("30");
  });
});
