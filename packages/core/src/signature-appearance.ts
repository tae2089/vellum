import type { Annotation } from "./annotation-types.js";

// Rendering is a property of this particular worker snapshot, not a persisted
// annotation attribute. A copied, moved or re-imported signature needs new ink.
const painted = new WeakSet<Annotation>();

export function markRenderedSignatures(annotations: Annotation[], ids?: readonly string[]) {
  if (!ids?.length) return;
  const native = new Set(ids);
  for (const a of annotations) {
    if (a.kind.type === "signature" && native.has(a.id)) painted.add(a);
  }
}

/** True when the current PDF page bitmap already includes this signature image. */
export function hasRenderedSignature(annotation: Annotation): boolean {
  return painted.has(annotation);
}
