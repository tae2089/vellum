import type { PageInfo } from "../types.js";

/**
 * The worker measures pages in the file's own units, which annotation, redaction and export
 * coordinates are written in. Everything that shows or prints a page wants its real size in
 * points, so `/UserUnit` is applied once, as page sizes leave the worker (#2468).
 */
export function withDisplaySizes<T>(response: T): T {
  const document = (response as { document?: { pages?: PageInfo[] } }).document;
  if (!document?.pages?.some((page) => page.userUnit)) return response;
  const pages = document.pages.map((page) =>
    page.userUnit
      ? { ...page, width: page.width * page.userUnit, height: page.height * page.userUnit }
      : page,
  );
  return { ...response, document: { ...document, pages } };
}
