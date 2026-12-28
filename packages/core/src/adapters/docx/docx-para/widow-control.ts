/**
 * How many of `count` lines stay when only `fit` have room: Word leaves at least two on
 * either side of a page break, so three or fewer lines move together (#3722).
 */
export function linesBeforeBreak(fit: number, count: number, widowControl = true): number {
  if (fit >= count || !widowControl) return Math.min(fit, count);
  const kept = Math.min(fit, count - 2);
  return kept < 2 ? 0 : kept;
}

/** How many lines a paragraph needs at the end of a page to start there. */
export function linesToStart(count: number, widowControl = true): number {
  if (!widowControl) return Math.min(1, count);
  return count <= 3 ? count : 2;
}
