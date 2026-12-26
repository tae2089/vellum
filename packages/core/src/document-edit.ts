import { VellumError } from "./errors.js";

/** A disposed worker may reject instead of returning a late result. Handle both paths. */
export async function runDocumentEdit<T>(
  current: () => boolean,
  edit: (current: () => boolean) => Promise<T>,
): Promise<T> {
  try {
    const result = await edit(current);
    if (current()) return result;
  } catch (error) {
    if (current()) throw error;
  }
  throw new VellumError("PAGE_OPERATION_FAILED", "Edit discarded: active document changed.");
}
