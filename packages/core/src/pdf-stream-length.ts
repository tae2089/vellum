import { VellumError } from "./errors.js";
import { rewritePdfEntries } from "./pdf-name-entries.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";

// Only a single top-level field can delimit the stream. In particular, a
// nested resource dictionary or a string may quote a different /Length.
export function streamLengthField(dict: string) {
  let value: string | undefined;
  let count = 0;
  try {
    rewritePdfEntries(dict, ({ depth, key, valueStart, end }) => {
      if (depth === 1 && key === "Length") {
        value = dict.slice(valueStart, end);
        count++;
      }
      return undefined;
    });
  } catch (error) {
    if (error instanceof VellumError) return;
    throw error;
  }
  return count === 1 && value ? stripPdfComments(value).trim() : undefined;
}
