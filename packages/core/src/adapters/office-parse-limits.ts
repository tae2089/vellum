import { VellumError } from "../errors.js";
import { createZipReadBudget, listZipEntries } from "./office-zip.js";

const MAX_FALLBACK_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_FALLBACK_ENTRIES = 4096;
const MAX_FALLBACK_READ_BYTES = 32 * 1024 * 1024;

/** Limit work on the main thread without changing the dedicated Worker's ZIP budget. */
export function openOfficeArchive(bytes: Uint8Array, useFallbackLimits: boolean) {
  if (!useFallbackLimits) {
    return { entries: listZipEntries(bytes), budget: createZipReadBudget() };
  }
  if (bytes.byteLength > MAX_FALLBACK_INPUT_BYTES) {
    throw new VellumError("OFFICE_FALLBACK_LIMIT", "Office fallback input exceeds 16 MiB.");
  }
  const entries = listZipEntries(bytes, MAX_FALLBACK_ENTRIES);
  let declaredBytes = 0;
  for (const entry of entries) {
    declaredBytes += entry.uncompressedSize;
    if (declaredBytes > MAX_FALLBACK_READ_BYTES) {
      throw new VellumError("OFFICE_FALLBACK_LIMIT", "Office fallback archive exceeds 32 MiB.");
    }
  }
  // Some parts are read more than once. Account for actual reads separately.
  const budget = createZipReadBudget(MAX_FALLBACK_READ_BYTES);
  budget.useFallbackLimits = true;
  return { entries, budget };
}
