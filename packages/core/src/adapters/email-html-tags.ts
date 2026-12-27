import type { EditMark, HtmlTextBuilder } from "./email-html-builder.js";
import { decodeHtmlEntities, readTagAttribute, sanitizeSafeHref } from "./email-html-entities.js";

const MAX_STACK_DEPTH = 16;

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "figure",
  "figcaption",
  "hr",
  "address",
]);

const INLINE_TAGS = new Set([
  "abbr",
  "b",
  "bdi",
  "bdo",
  "big",
  "cite",
  "code",
  "dfn",
  "em",
  "font",
  "i",
  "kbd",
  "mark",
  "q",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "tt",
  "u",
  "var",
]);

export const SKIP_CONTENT_TAGS = new Set(["head", "style", "script"]);

interface LinkEntry {
  safeUrl: string | null;
  labelStart: number;
}

interface ListEntry {
  kind: "ul" | "ol";
  id: number;
  next: number;
  increment: 1 | -1;
}

const EDIT_MARKS: ReadonlyMap<string, EditMark> = new Map([
  ["del", "~~"],
  ["s", "~~"],
  ["strike", "~~"],
  ["ins", "++"],
]);

export interface HtmlState {
  inPre: boolean;
  skipTag: string | null;
  links: LinkEntry[];
  lists: ListEntry[];
  tableRowHasCell: boolean[];
  /** Rendered item count per list, in document order. */
  itemCounts: number[];
  /** `itemCounts` of a completed pass, needed to number `<ol reversed>` (#2498). */
  knownItemCounts: readonly number[];
}

function trimEditMarks(label: string): string {
  let start = 0;
  let end = label.length;
  while (label.startsWith("~~", start) || label.startsWith("++", start)) start += 2;
  while (end - 2 >= start && /^(?:~~|\+\+)$/.test(label.slice(end - 2, end))) end -= 2;
  return label.slice(start, end);
}

export function flushLink(builder: HtmlTextBuilder, entry: LinkEntry): void {
  if (!entry.safeUrl) return;
  const label = builder.sliceFrom(entry.labelStart).trim();
  if (!label) {
    builder.emitText(entry.safeUrl, false);
    return;
  }
  const lowerLabel = trimEditMarks(label).toLowerCase();
  const lowerUrl = entry.safeUrl.toLowerCase();
  const bareMail = lowerUrl.startsWith("mailto:") ? lowerUrl.slice(7) : "";
  if (lowerLabel === lowerUrl || (bareMail && lowerLabel === bareMail)) return;
  builder.emitText(` (${entry.safeUrl})`, false);
}

function parseHtmlInteger(raw: string | undefined): number | undefined {
  const value = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(value) ? value : undefined;
}

function openList(name: "ul" | "ol", attrs: string, st: HtmlState, step: () => void): void {
  if (st.lists.length >= MAX_STACK_DEPTH) return;
  const id = st.itemCounts.length;
  st.itemCounts.push(0);
  const reversed = name === "ol" && readTagAttribute(attrs, "reversed", step) !== undefined;
  const start = name === "ol" ? parseHtmlInteger(readTagAttribute(attrs, "start", step)) : 1;
  st.lists.push({
    kind: name,
    id,
    next: start ?? (reversed ? (st.knownItemCounts[id] ?? 0) : 1),
    increment: reversed ? -1 : 1,
  });
}

function openListItem(
  attrs: string,
  builder: HtmlTextBuilder,
  st: HtmlState,
  step: () => void,
): void {
  const list = st.lists[st.lists.length - 1];
  if (list?.kind !== "ol") {
    builder.emitLiteral("• ", true);
    return;
  }
  st.itemCounts[list.id] = (st.itemCounts[list.id] ?? 0) + 1;
  const ordinal = parseHtmlInteger(readTagAttribute(attrs, "value", step)) ?? list.next;
  list.next = ordinal + list.increment;
  builder.emitLiteral(`${ordinal}. `, true);
}

function closeList(name: "ul" | "ol", lists: ListEntry[]): void {
  for (let k = lists.length - 1; k >= 0; k--) {
    if (lists[k]?.kind === name) {
      lists.splice(k, 1);
      break;
    }
  }
}

function handleListTag(
  name: "ul" | "ol" | "li",
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  st: HtmlState,
  step: () => void,
): void {
  builder.emitNewline(false);
  if (name === "li") {
    if (!isClose) openListItem(attrs, builder, st, step);
  } else if (isClose) closeList(name, st.lists);
  else openList(name, attrs, st, step);
}

/** Shows an image's alternative text, since this text view does not draw images (#2499). */
function handleImageTag(attrs: string, builder: HtmlTextBuilder, step: () => void): void {
  builder.emitSpace();
  const alt = readTagAttribute(attrs, "alt", step);
  if (!alt) return;
  builder.emitText(decodeHtmlEntities(alt, step), false);
  builder.emitSpace();
}

function handleTableTag(
  name: string,
  isClose: boolean,
  builder: HtmlTextBuilder,
  tableRowHasCell: boolean[],
): void {
  if (name === "td" || name === "th") {
    if (isClose) return;
    const topIdx = tableRowHasCell.length - 1;
    if (topIdx >= 0 && tableRowHasCell[topIdx]) {
      builder.emitLiteral(" | ", true);
    } else if (topIdx >= 0) {
      tableRowHasCell[topIdx] = true;
    }
    return;
  }
  builder.emitNewline(false);
  if (name === "table") {
    if (!isClose && tableRowHasCell.length < MAX_STACK_DEPTH) tableRowHasCell.push(false);
    else if (isClose && tableRowHasCell.length > 0) tableRowHasCell.pop();
  } else if (name === "tr" && !isClose && tableRowHasCell.length > 0) {
    tableRowHasCell[tableRowHasCell.length - 1] = false;
  }
}

const TABLE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th"]);

function handleAnchorTag(
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  links: LinkEntry[],
  step: () => void,
): void {
  if (isClose) {
    const entry = links.pop();
    if (entry) flushLink(builder, entry);
    return;
  }
  if (links.length >= MAX_STACK_DEPTH) return;
  const href = readTagAttribute(attrs, "href", step);
  const decoded = href ? decodeHtmlEntities(href, step) : "";
  links.push({
    safeUrl: decoded ? sanitizeSafeHref(decoded) : null,
    labelStart: builder.length,
  });
}

export function handleTag(
  name: string,
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  st: HtmlState,
  step: () => void,
): void {
  if (name === "br") {
    builder.emitNewline(true);
    return;
  }
  if (name === "pre") {
    builder.emitNewline(false);
    st.inPre = !isClose;
    return;
  }
  if (name === "a") {
    handleAnchorTag(isClose, attrs, builder, st.links, step);
    return;
  }
  if (name === "ul" || name === "ol" || name === "li") {
    handleListTag(name, isClose, attrs, builder, st, step);
    return;
  }
  if (name === "img") {
    if (!isClose) handleImageTag(attrs, builder, step);
    return;
  }
  const editMark = EDIT_MARKS.get(name);
  if (editMark) {
    if (isClose) builder.endMark(editMark);
    else builder.startMark(editMark);
    return;
  }
  if (TABLE_TAGS.has(name)) {
    handleTableTag(name, isClose, builder, st.tableRowHasCell);
    return;
  }
  if (BLOCK_TAGS.has(name)) builder.emitNewline(false);
  else if (!INLINE_TAGS.has(name)) builder.emitSpace();
}
