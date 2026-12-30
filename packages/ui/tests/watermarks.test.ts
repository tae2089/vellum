import type { Annotation, PageInfo, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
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
});
