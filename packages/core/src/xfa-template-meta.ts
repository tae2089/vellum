import { checkPdfDataLimit } from "./pdf-data-limits.js";
import {
  createXfaAttributeReader,
  readXmlTagHeader,
  skipSpecialNodeNonThrowing,
  type XfaAttributeReader,
  type XfaAttributes,
} from "./xfa-template-scan.js";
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
export function parseXfaFieldGeometry(attrs: XfaAttributes, pageIndex?: number): XfaFieldGeometry {
  const xPt = parseXfaLengthPt(attrs.x);
  const yPt = parseXfaLengthPt(attrs.y);
  const widthPt = parseXfaLengthPt(attrs.w);
  const heightPt = parseXfaLengthPt(attrs.h);
  const out: XfaFieldGeometry = {};
  if (xPt !== undefined) out.xPt = xPt;
  if (yPt !== undefined) out.yPt = yPt;
  if (widthPt !== undefined) out.widthPt = widthPt;
  if (heightPt !== undefined) out.heightPt = heightPt;
  if (pageIndex !== undefined) out.pageIndex = pageIndex;
  return out;
}

const CHOICE_VALUE_TAGS = new Set(["text", "integer", "decimal", "date"]);

interface ChoiceScanState {
  inItems: boolean;
  isSaveBlock: boolean;
  listCount: number;
  currentItems: string[];
  activeTag: string | null;
  activeText: string;
  preferredItems: string[] | undefined;
  fallbackItems: string[] | undefined;
  readAttributes: XfaAttributeReader;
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

function addChoiceItem(st: ChoiceScanState, value: string): void {
  checkPdfDataLimit("xfa-choice-items", st.currentItems.length + 1, MAX_XFA_CHOICE_ITEMS);
  st.currentItems.push(value.trim());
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
    st.listCount += 1;
    checkPdfDataLimit("xfa-choice-lists", st.listCount, MAX_XFA_CHOICE_LISTS);
    st.inItems = true;
    st.isSaveBlock = st.readAttributes(attrs).save === "1";
    st.currentItems = [];
    st.activeTag = null;
    st.activeText = "";
    if (selfClosing) finalizeChoiceBlock(st);
    return;
  }
  if (!st.inItems || !CHOICE_VALUE_TAGS.has(tag)) return;
  if (isClose && st.activeTag === tag) {
    addChoiceItem(st, st.activeText);
    st.activeTag = null;
    st.activeText = "";
  } else if (!isClose && st.activeTag === null) {
    if (selfClosing) addChoiceItem(st, "");
    else st.activeTag = tag;
  }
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
    readAttributes: createXfaAttributeReader(),
  };
  const appendCdata = (text: string) => {
    if (st.activeTag !== null) st.activeText += text;
  };
  let i = 0;
  while (i < fieldBody.length) {
    const lt = fieldBody.indexOf("<", i);
    if (lt < 0) break;
    if (st.activeTag !== null && lt > i) st.activeText += decodeXmlEntities(fieldBody.slice(i, lt));
    const skipped = skipSpecialNodeNonThrowing(fieldBody, lt, appendCdata);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const header = readXmlTagHeader(fieldBody, lt);
    if (!header) break;
    stepChoiceTag(st, header.lowerName, header.attrs, header.isClose, header.selfClosing);
    i = header.next;
  }
  return st.preferredItems ?? st.fallbackItems;
}
