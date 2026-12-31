import type { AnnotationRect } from "@vellum-sdk/core";

export interface SnapGuide {
  axis: "x" | "y";
  pos: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

const PAGE_SNAP_LINES = [0.05, 0.5, 0.95] as const;

function collectAxisTargets(siblings: readonly AnnotationRect[], axis: "x" | "y"): number[] {
  const targets: number[] = [...PAGE_SNAP_LINES];
  for (const r of siblings) {
    const start = axis === "x" ? r.x : r.y;
    const size = axis === "x" ? r.width : r.height;
    targets.push(start, start + size / 2, start + size);
  }
  return targets;
}

function snapAxis(
  start: number,
  size: number,
  targets: readonly number[],
  threshold: number,
): { delta: number; pos: number | null } {
  const edges = [start, start + size / 2, start + size];
  let bestDelta = 0;
  let bestAbs = threshold + Number.EPSILON;
  let bestPos: number | null = null;
  for (const edge of edges) {
    for (const target of targets) {
      const delta = target - edge;
      const abs = Math.abs(delta);
      if (abs <= threshold && abs < bestAbs) {
        bestAbs = abs;
        bestDelta = delta;
        bestPos = target;
      }
    }
  }
  return bestPos === null ? { delta: 0, pos: null } : { delta: bestDelta, pos: bestPos };
}

/**
 * Computes smart alignment snap offsets and visible guide lines for a dragged
 * annotation against page margins (`0.05`/`0.95`), page center (`0.5`), and
 * sibling annotation edges/centers in normalized `[0..1]` display coordinates.
 */
export function computeAnnotationSnap(
  candidate: AnnotationRect,
  siblings: readonly AnnotationRect[],
  threshold = 0.01,
): SnapResult {
  const xSnap = snapAxis(
    candidate.x,
    candidate.width,
    collectAxisTargets(siblings, "x"),
    threshold,
  );
  const ySnap = snapAxis(
    candidate.y,
    candidate.height,
    collectAxisTargets(siblings, "y"),
    threshold,
  );
  const guides: SnapGuide[] = [];
  if (xSnap.pos !== null) guides.push({ axis: "x", pos: xSnap.pos });
  if (ySnap.pos !== null) guides.push({ axis: "y", pos: ySnap.pos });
  return { dx: xSnap.delta, dy: ySnap.delta, guides };
}
