import { checkPdfDataLimit } from "./pdf-data-limits.js";
import { readXmlTagHeader, skipSpecialNodeNonThrowing } from "./xfa-template-scan.js";
import { decodeXmlEntities } from "./xml-entities.js";

export const MAX_XFA_CHOICE_LISTS = 64;
export const MAX_XFA_CHOICE_ITEMS = 1000;

export interface XfaFieldGeometry {
  xPt?: number;
  yPt?: number;
  widthPt?: number;
  heightPt?: number;
  pageIndex?: number;
}

function readAttrValue(attrs: string, attrName: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(attrs);
  return m?.[1] ?? m?.[2];
}

/** Converts an XFA measurement string (`in`, `mm`, `cm`, `pt`, or bare number) to PDF points (#823). */
export function parseXfaLengthPt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(in|mm|cm|pt)?\s*$/i.exec(raw);
  if (!m?.[1]) return undefined;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num)) return undefined;
  const unit = (m[2] ?? "pt").toLowerCase();
  if (unit === "in") return num * 72;
  if (unit === "mm") return (num * 72) / 25.4;
  if (unit === "cm") return (num * 72) / 2.54;
  return num;
}

/** Extracts optional XFA field geometry (`x`, `y`, `w`, `h`) and page index from XML attributes (#823). */
export function parseXfaFieldGeometry(attrs: string, pageIndex?: number): XfaFieldGeometry {
  const xPt = parseXfaLengthPt(readAttrValue(attrs, "x"));
  const yPt = parseXfaLengthPt(readAttrValue(attrs, "y"));
  const widthPt = parseXfaLengthPt(readAttrValue(attrs, "w"));
  const heightPt = parseXfaLengthPt(readAttrValue(attrs, "h"));
  const out: XfaFieldGeometry = {};
  if (xPt !== undefined) out.xPt = xPt;
  if (yPt !== undefined) out.yPt = yPt;
  if (widthPt !== undefined) out.widthPt = widthPt;
  if (heightPt !== undefined) out.heightPt = heightPt;
  if (pageIndex !== undefined) out.pageIndex = pageIndex;
  return out;
}

const CHOICE_VALUE_TAGS = new Set(["text", "integer", "decimal", "date"]);

function unescapeChoiceItem(raw: string): string {
  return decodeXmlEntities(raw).trim();
}

interface ChoiceScanState {
  inItems: boolean;
  isSaveBlock: boolean;
  listCount: number;
  currentItems: string[];
  activeTag: string | null;
  activeText: string;
  preferredItems: string[] | undefined;
  fallbackItems: string[] | undefined;
}

function finalizeChoiceBlock(st: ChoiceScanState): void {
  if (!st.inItems) return;
  if (st.fallbackItems === undefined) st.fallbackItems = st.currentItems;
  if (!st.isSaveBlock && st.preferredItems === undefined) {
    st.preferredItems = st.currentItems;
  }
  st.inItems = false;
  st.activeTag = null;
  st.activeText = "";
  st.currentItems = [];
}

function stepChoiceTag(
  st: ChoiceScanState,
  tag: string,
  attrs: string,
  isClose: boolean,
  selfClosing: boolean,
): void {
  if (tag === "items") {
    if (isClose) {
      finalizeChoiceBlock(st);
      return;
    }
    if (selfClosing) {
      st.listCount += 1;
      checkPdfDataLimit("xfa-choice-lists", st.listCount, MAX_XFA_CHOICE_LISTS);
      return;
    }
    st.listCount += 1;
    checkPdfDataLimit("xfa-choice-lists", st.listCount, MAX_XFA_CHOICE_LISTS);
    st.inItems = true;
    st.isSaveBlock = /\bsave\s*=\s*["']1["']/i.test(attrs);
    st.currentItems = [];
    st.activeTag = null;
    st.activeText = "";
    return;
  }
  if (!st.inItems || !CHOICE_VALUE_TAGS.has(tag) || selfClosing) return;
  if (!isClose && st.activeTag === null) {
    st.activeTag = tag;
    st.activeText = "";
  } else if (isClose && st.activeTag === tag) {
    const value = unescapeChoiceItem(st.activeText);
    if (value.length > 0) {
      checkPdfDataLimit("xfa-choice-items", st.currentItems.length + 1, MAX_XFA_CHOICE_ITEMS);
      st.currentItems.push(value);
    }
    st.activeTag = null;
    st.activeText = "";
  }
}

function consumeChoiceSpecialNode(
  fieldBody: string,
  lt: number,
  st: ChoiceScanState,
): number | null {
  const skipped = skipSpecialNodeNonThrowing(fieldBody, lt);
  if (skipped === null) return null;
  if (st.activeTag !== null && fieldBody.startsWith("<![CDATA[", lt)) {
    const end = fieldBody.indexOf("]]>", lt + 9);
    st.activeText += fieldBody.slice(lt + 9, end >= 0 ? end : fieldBody.length);
  }
  return skipped;
}

/**
 * Extracts choice list options from XFA `<items>` blocks in a single linear O(N) pass,
 * preferring display items over `save="1"`, using the shared XML entity decoder (#990, #1333),
 * and enforcing list/item count limits (#823, #1408).
 */
export function extractXfaChoiceOptions(fieldBody: string): string[] | undefined {
  const st: ChoiceScanState = {
    inItems: false,
    isSaveBlock: false,
    listCount: 0,
    currentItems: [],
    activeTag: null,
    activeText: "",
    preferredItems: undefined,
    fallbackItems: undefined,
  };
  let i = 0;
  while (i < fieldBody.length) {
    const lt = fieldBody.indexOf("<", i);
    if (lt < 0) break;
    if (st.activeTag !== null && lt > i) st.activeText += fieldBody.slice(i, lt);
    const skipped = consumeChoiceSpecialNode(fieldBody, lt, st);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const header = readXmlTagHeader(fieldBody, lt);
    if (!header) break;
    stepChoiceTag(st, header.lowerName, header.attrs, header.isClose, header.selfClosing);
    i = header.next;
  }
  const chosen = st.preferredItems ?? st.fallbackItems;
  return chosen && chosen.length > 0 ? chosen : undefined;
}
