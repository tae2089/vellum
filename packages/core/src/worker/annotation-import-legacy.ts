import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

// For older modules without the atomic, per-page Rust import. These mirror the
// active store limits in crates/vellum-core/src/annotation.rs.
const MAX_COUNT = 5_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function failed(): VellumError {
  return new VellumError("XFDF_IMPORT_FAILED", "Could not import XFDF within annotation limits.");
}

function validate(items: Annotation[]): void {
  if (items.length > MAX_COUNT) throw failed();
  let remaining = MAX_IMAGE_BYTES;
  const encoder = new TextEncoder();
  for (const { kind } of items) {
    if ((kind.type === "stamp" || kind.type === "signature") && kind.imageDataUrl) {
      remaining -= encoder.encode(kind.imageDataUrl).length;
      if (remaining < 0) throw failed();
    }
  }
}

export function importLegacyXfdf(
  core: VellumCoreModule,
  store: number,
  normalized: string,
  replace: boolean,
  list: (core: VellumCoreModule, store: number) => Annotation[],
  commit: (core: VellumCoreModule, store: number, items: Annotation[]) => void,
): number {
  // Legacy import mutates its destination. Stage it separately so rejected
  // batches cannot clear the live document or change the redo stack.
  const scratch = core._vellum_rs_store_create();
  if (!scratch || scratch === store) throw failed();
  try {
    const count = withWasmBuffers(core, ({ utf8 }) =>
      core._vellum_rs_store_import_xfdf(scratch, utf8(normalized, "annotation store payload")),
    );
    if (count < 0 || count > MAX_COUNT) throw failed();
    const incoming = list(core, scratch);
    validate(incoming);
    if (replace) {
      commit(core, store, incoming);
    } else if (incoming.length) {
      const next = list(core, store);
      const positions = new Map<string, number>();
      for (const [index, { id }] of next.entries()) {
        if (!positions.has(id)) positions.set(id, index);
      }
      for (const item of incoming) {
        const index = positions.get(item.id) ?? next.length;
        positions.set(item.id, index);
        next[index] = item;
      }
      validate(next);
      commit(core, store, next);
    }
    return count;
  } finally {
    core._vellum_rs_store_destroy(scratch);
  }
}
