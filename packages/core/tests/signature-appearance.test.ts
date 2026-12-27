import { expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { hasRenderedSignature } from "../src/signature-appearance.js";
import { sendListAnnotations } from "../src/worker/worker-client-ops.js";

it("native signature paint is local to a worker snapshot and never serialized #2376", async () => {
  const signature: Annotation = {
    id: "signature",
    pageIndex: 0,
    rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
    color: { r: 0, g: 0, b: 0, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "signature", imageDataUrl: "data:image/png;base64,AA==" },
  };
  const missing = { ...signature, id: "missing" };
  const note: Annotation = { ...signature, id: "note", kind: { type: "note", contents: "text" } };
  const before = JSON.stringify([signature, missing, note]);
  const listed = await sendListAnnotations(async () => ({
    id: 1,
    ok: true,
    type: "listAnnotations",
    annotations: [signature, missing, note],
    renderedSignatureIds: ["signature", "note"],
  }));
  expect(listed.map(hasRenderedSignature)).toEqual([true, false, false]);
  expect(JSON.stringify(listed)).toEqual(before);
  expect(hasRenderedSignature(structuredClone(signature))).toBe(false);
  expect(hasRenderedSignature({ ...signature })).toBe(false);
});
