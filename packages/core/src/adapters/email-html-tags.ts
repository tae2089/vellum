import type { HtmlTextBuilder } from "./email-html-builder.js";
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
  "del",
  "dfn",
  "em",
  "font",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "time",
  "tt",
  "u",
  "var",
]);

const SKIP_CONTENT_TAGS = new Set(["head", "style", "script"]);

interface LinkEntry {
  safeUrl: string | null;
  labelStart: number;
}

interface ListEntry {
  kind: "ul" | "ol";
  index: number;
}

export interface HtmlState {
  inPre: boolean;
  skipTag: string | null;
  links: LinkEntry[];
  lists: ListEntry[];
  tableRowHasCell: boolean[];
}

export function flushLink(builder: HtmlTextBuilder, entry: LinkEntry): void {
  if (!entry.safeUrl) return;
  const label = builder.sliceFrom(entry.labelStart).trim();
  if (!label) {
    builder.emitText(entry.safeUrl, false);
    return;
  }
  const lowerLabel = label.toLowerCase();
  const lowerUrl = entry.safeUrl.toLowerCase();
  const bareMail = lowerUrl.startsWith("mailto:") ? lowerUrl.slice(7) : "";
  if (lowerLabel === lowerUrl || (bareMail && lowerLabel === bareMail)) return;
  builder.emitText(` (${entry.safeUrl})`, false);
}

function openList(name: "ul" | "ol", attrs: string, lists: ListEntry[], step: () => void): void {
  if (lists.length >= MAX_STACK_DEPTH) return;
  const startRaw = name === "ol" ? readTagAttribute(attrs, "start", step) : undefined;
  const startNum = startRaw ? Number.parseInt(startRaw, 10) : 1;
  lists.push({ kind: name, index: Number.isFinite(startNum) ? startNum - 1 : 0 });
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
  lists: ListEntry[],
  step: () => void,
): void {
  builder.emitNewline(false);
  if (name === "li") {
    if (isClose) return;
    const top = lists[lists.length - 1];
    if (top?.kind === "ol") {
      top.index += 1;
      builder.emitLiteral(`${top.index}. `, true);
    } else {
      builder.emitLiteral("• ", true);
    }
    return;
  }
  if (isClose) closeList(name, lists);
  else openList(name, attrs, lists, step);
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
  if (!isClose && SKIP_CONTENT_TAGS.has(name)) {
    st.skipTag = name;
    return;
  }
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
    handleListTag(name, isClose, attrs, builder, st.lists, step);
    return;
  }
  if (TABLE_TAGS.has(name)) {
    handleTableTag(name, isClose, builder, st.tableRowHasCell);
    return;
  }
  if (BLOCK_TAGS.has(name)) builder.emitNewline(false);
  else if (!INLINE_TAGS.has(name)) builder.emitSpace();
}
