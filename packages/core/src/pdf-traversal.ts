import { VellumError } from "./errors.js";
import { resolveArrayInner, stripPdfComments } from "./pdf-page-tree-parse.js";

export const MAX_PDF_TREE_DEPTH = 64;

/** The first node is at depth 1. Count terminal nodes as well as branches. */
export function checkPdfDepth(depth: number): void {
  if (depth > MAX_PDF_TREE_DEPTH) {
    throw new VellumError("PDF_STRUCTURE_LIMIT_EXCEEDED", "PDF structure is too deeply nested.", {
      details: { limit: MAX_PDF_TREE_DEPTH },
    });
  }
}

/** One instance per traversal. A repeated edge does not increase depth. */
export class PdfTraversal {
  private readonly seen = new Set<number | string>();

  enter(id: number | string, depth: number): boolean {
    if (this.seen.has(id)) return false;
    checkPdfDepth(depth);
    this.seen.add(id);
    return true;
  }
}

export function resolveKidsArrayBody(
  pagesBody: string,
  objMap: ReadonlyMap<number, string>,
): string | null {
  return resolveArrayInner(stripPdfComments(pagesBody), "Kids", objMap);
}

export function resolvePagesRoot(rootBody: string): number | undefined {
  const ref = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(stripPdfComments(rootBody))?.[1];
  return ref ? Number.parseInt(ref, 10) : undefined;
}
