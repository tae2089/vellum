import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { validateXlsxNumFmtCode } from "./xlsx-numfmt-limits.js";
import type { XlsxDxfStyle } from "./xlsx-types.js";
export function differentialFormat(
  header: string | undefined,
  formats: ReadonlyMap<number, string>,
) {
  if (!header) return;
  const id = Number.parseInt(getXmlAttr(header, "numFmtId") ?? "164", 10);
  const raw = getXmlAttr(header, "formatCode");
  const code = raw ? decodeXmlEntities(raw) : formats.get(id);
  if (!Number.isInteger(id) || id < 0 || (code && !validateXlsxNumFmtCode(code).valid)) return;
  return { id, code };
}

// Missing flags inherit the cell font. Explicit false must clear the existing style.
export function differentialFont(flags: XlsxDxfStyle, body?: string) {
  if (!body) return flags;
  for (const [key, tag] of [
    ["bold", "b"],
    ["italic", "i"],
    ["underline", "u"],
    ["strike", "strike"],
  ] as const) {
    if (matchTagBlocks(body, tag).length && !flags[key]) flags[key] = false;
  }
  return flags;
}
