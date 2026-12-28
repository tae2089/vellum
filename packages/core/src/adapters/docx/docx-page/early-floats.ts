import type { DocxAnchor } from "../docx-anchor.js";
import type { DocxLayoutPage } from "../docx-layout-types.js";

/** A floating object asked above its paragraph, over text that was already set. */
export interface EarlyFloat {
  page: number;
  at: { x: number; y: number };
  rect: NonNullable<DocxLayoutPage["frameRects"]>[number];
}

/**
 * Word wraps the earlier text around such an object. A first pass notes where it was asked;
 * a second one keeps that room free from the start of its page (#3466).
 */
export class EarlyFloats {
  readonly wanted = new Map<DocxAnchor, EarlyFloat>();
  private readonly used = new Set<DocxAnchor>();

  constructor(private readonly placed: ReadonlyMap<DocxAnchor, EarlyFloat> = new Map()) {}

  /** Takes the room of the objects of a page that has just begun. */
  apply(page: DocxLayoutPage) {
    for (const float of this.placed.values()) {
      if (float.page !== page.pageIndex) continue;
      page.frameRects ??= [];
      page.frameRects.push(float.rect);
    }
  }

  /**
   * Where a noted object goes, if its paragraph still is on the page it was noted on. Tables
   * do not wrap round it, so one under it rules the place out.
   */
  take(anchor: DocxAnchor, page: DocxLayoutPage) {
    const float = this.placed.get(anchor);
    if (float?.page !== page.pageIndex) return undefined;
    const { x, y, width, height } = float.rect;
    const table = page.cells.some(
      (c) => c.x < x + width && x < c.x + c.width && c.y < y + height && y < c.y + c.height,
    );
    if (table) return undefined;
    this.used.add(anchor);
    return float.at;
  }

  /** Every noted object found its page again. */
  get complete() {
    return this.used.size === this.placed.size;
  }
}

/** Lays out once more when an object was asked above its paragraph; else the first stands. */
export function withEarlyFloats<T extends { sections: { early: EarlyFloats } }>(
  run: (placed?: ReadonlyMap<DocxAnchor, EarlyFloat>) => T,
): T {
  const first = run();
  const { wanted } = first.sections.early;
  if (!wanted.size) return first;
  const second = run(wanted);
  return second.sections.early.complete ? second : first;
}
