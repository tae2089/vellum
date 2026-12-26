import { VellumError } from "./errors.js";

// Keep pattern length and group depth aligned with vellum-core/mini_regex_parse.rs.
// Native RegExp does not expose internal backtracking steps, so enforce both a
// cumulative scan budget and a wall-clock deadline outside the matching thread.
export const REGEX_SEARCH_MS = 2_000;
export const MAX_SCANS = 200_000;

export function limitExceeded() {
  return new VellumError("REGEX_LIMIT_EXCEEDED", "Regex search exceeded safety limits.");
}

export function validateRegexPattern(query: string): void {
  let length = 0;
  let depth = 0;
  let inClass = false;
  let escaped = false;
  for (const char of query) {
    if (++length > 256) throw limitExceeded();
    if (escaped) escaped = false;
    else if (char === "\\") escaped = true;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (!inClass && char === "(" && ++depth > 12) throw limitExceeded();
    else if (!inClass && char === ")" && depth > 0) depth--;
  }
}
