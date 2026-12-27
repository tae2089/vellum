import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseCellRef } from "./xlsx-cols.js";

const MAX_NAME_HOPS = 8;
const SHEET_PREFIX = "(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?";
const RANGE_RE = new RegExp(
  `^${SHEET_PREFIX}\\$?([a-z]{1,3})\\$?([1-9]\\d{0,6})(?::\\$?([a-z]{1,3})\\$?([1-9]\\d{0,6}))?$`,
  "i",
);
const NAME_RE = new RegExp(`^${SHEET_PREFIX}([^'!:(),;\\s]+)$`);

export interface XlsxRangeRef {
  /** Sheet named by the reference; absent when the reference has no sheet part. */
  sheet?: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

function sheetPart(quoted: string | undefined, bare: string | undefined): string | undefined {
  return quoted?.replaceAll("''", "'") ?? bare;
}

/** Parses a direct A1 reference such as `'My sheet'!$A$1:$C$3`. Whole rows and columns are rejected. */
export function parseXlsxRangeRef(ref: string): XlsxRangeRef | null {
  const m = RANGE_RE.exec(ref.trim());
  if (!m) return null;
  const a = parseCellRef(`${m[3]}${m[4]}`);
  const b = m[5] ? parseCellRef(`${m[5]}${m[6]}`) : a;
  const sheet = sheetPart(m[1], m[2]);
  return {
    ...(sheet === undefined ? {} : { sheet }),
    startRow: Math.min(a.row, b.row),
    startCol: Math.min(a.col, b.col),
    endRow: Math.max(a.row, b.row),
    endCol: Math.max(a.col, b.col),
  };
}

/** Workbook defined names, keyed `sheet!name` for local names and `!name` for global ones. */
export function parseXlsxDefinedNames(wbXml: string): Map<string, string> {
  const names = new Map<string, string>();
  const tags = matchTagBlocks(wbXml, "definedName");
  if (tags.length === 0) return names;
  const sheets = matchTagBlocks(wbXml, "sheet");
  for (const tag of tags) {
    const name = getXmlAttr(tag.header, "name");
    if (!name) continue;
    const local = getXmlAttr(tag.header, "localSheetId");
    const scope = local === null ? "" : getXmlAttr(sheets[Number(local)]?.header ?? "", "name");
    if (scope === null) continue;
    names.set(`${scope}!${name}`.toLowerCase(), decodeXmlEntities(tag.body).trim());
  }
  return names;
}

/** Follows defined names to a direct range. Computed and circular names give `null`. */
export function resolveXlsxRangeRef(
  ref: string,
  currentSheet: string,
  names: ReadonlyMap<string, string>,
): XlsxRangeRef | null {
  let text = ref.trim();
  for (let hop = 0; hop < MAX_NAME_HOPS; hop++) {
    const range = parseXlsxRangeRef(text);
    if (range) return range;
    const m = NAME_RE.exec(text);
    if (!m?.[3]) return null;
    const scope = sheetPart(m[1], m[2]) ?? currentSheet;
    const next = names.get(`${scope}!${m[3]}`.toLowerCase()) ?? names.get(`!${m[3]}`.toLowerCase());
    if (next === undefined) return null;
    text = next;
  }
  return null;
}
