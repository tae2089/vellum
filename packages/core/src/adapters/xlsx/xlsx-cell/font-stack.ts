import type { XlsxCell, XlsxTextRun } from "../xlsx-types.js";

/** The typeface a cell or rich-text run names (#2755). */
export type XlsxNamedCell = XlsxCell & { fontName?: string };
export type XlsxNamedRun = XlsxTextRun & { fontName?: string };

const MONOSPACE = /courier|consolas|mono|menlo|monaco|lucida console|gothic ?che|체$/i;
const SANS = /sans|gothic|고딕/i;
const SERIF =
  /times|georgia|cambria|garamond|serif|roman|book antiqua|palatino|mincho|ming|simsun|batang|gungsuh|바탕|명조|궁서|明朝|宋/i;

function fallbackKind(name: string): string[] {
  if (MONOSPACE.test(name)) return ["monospace"];
  return !SANS.test(name) && SERIF.test(name) ? ["serif"] : [];
}

/**
 * The CSS family list for a named typeface: the face itself, a generic of its kind for when it
 * is not installed, then the viewer's own stack.
 */
export function fontStackFor(name: string | undefined, fallback: string): string {
  // A leading `@` marks the vertical variant of an East Asian face.
  const face = name?.replace(/["\\]/g, "").replace(/^@/, "").trim();
  if (!face) return fallback;
  return [`"${face}"`, ...fallbackKind(face), fallback].join(", ");
}
