import { decodeXmlEntities } from "../../../xml-entities.js";
import { escapeXml } from "../docx-xml-utils.js";

const TOGGLES: Record<string, "b" | "i" | "u"> = {
  b: "b",
  strong: "b",
  i: "i",
  em: "i",
  u: "u",
};
const BLOCKS = new Set(["p", "div", "li", "br", "h1", "h2", "h3", "h4", "h5", "h6"]);
const RUN_PROPS = { b: "<w:b/>", i: "<w:i/>", u: '<w:u w:val="single"/>' } as const;

interface Builder {
  out: string;
  runs: string;
  open: Record<"b" | "i" | "u", number>;
  /** Cells of the current row and rows of the current table, while inside one. */
  rows?: string[][];
  cell?: string;
  nested: number;
}

function endParagraph(state: Builder): void {
  if (!state.runs.trim()) {
    state.runs = "";
    return;
  }
  const paragraph = `<w:p>${state.runs}</w:p>`;
  state.runs = "";
  if (state.cell === undefined) state.out += paragraph;
  else state.cell += paragraph;
}

function endCell(state: Builder): void {
  endParagraph(state);
  if (state.cell === undefined) return;
  state.rows?.at(-1)?.push(`<w:tc>${state.cell || "<w:p/>"}</w:tc>`);
  state.cell = undefined;
}

function endTable(state: Builder): void {
  endCell(state);
  const rows = state.rows?.filter((row) => row.length > 0) ?? [];
  state.rows = undefined;
  if (rows.length === 0) return;
  const columns = Math.max(...rows.map((row) => row.length));
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((edge) => `<w:${edge} w:val="single" w:sz="4"/>`)
    .join("");
  const grid = '<w:gridCol w:w="2400"/>'.repeat(columns);
  const body = rows.map((row) => `<w:tr>${row.join("")}</w:tr>`).join("");
  state.out += `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
}

/** Tables inside tables are flattened into the outer cell. */
function tableTag(state: Builder, name: string, closing: boolean): void {
  if (name === "table") {
    if (!closing && state.rows) state.nested++;
    else if (!closing) {
      endParagraph(state);
      state.rows = [];
    } else if (state.nested > 0) state.nested--;
    else endTable(state);
    return;
  }
  if (!state.rows || state.nested > 0) {
    endParagraph(state);
    return;
  }
  endCell(state);
  if (closing) return;
  if (name === "tr") state.rows.push([]);
  else {
    if (state.rows.length === 0) state.rows.push([]);
    state.cell = "";
  }
}

function tag(state: Builder, name: string, closing: boolean): void {
  const toggle = TOGGLES[name];
  if (toggle) state.open[toggle] = Math.max(0, state.open[toggle] + (closing ? -1 : 1));
  else if (name === "table" || name === "tr" || name === "td" || name === "th")
    tableTag(state, name, closing);
  else if (BLOCKS.has(name)) endParagraph(state);
}

function text(state: Builder, raw: string): void {
  const value = decodeXmlEntities(raw.replace(/&nbsp;/g, " ")).replace(/\s+/g, " ");
  if (!value.trim() && !state.runs) return;
  const props = (["b", "i", "u"] as const)
    .filter((key) => state.open[key] > 0)
    .map((key) => RUN_PROPS[key])
    .join("");
  state.runs += `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
}

/**
 * WordprocessingML for an HTML `altChunk` (#2492): paragraphs, bold, italic,
 * underline and simple tables. Other markup only contributes its text.
 */
export function htmlChunkToWordXml(raw: string): string {
  const state: Builder = { out: "", runs: "", open: { b: 0, i: 0, u: 0 }, nested: 0 };
  const html = raw
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  for (const [token, slash, name] of html.matchAll(
    /<(\/?)([a-z][a-z0-9]*)[^>]*>|<![^>]*>|[^<]+|</gi,
  )) {
    if (name) tag(state, name.toLowerCase(), slash === "/");
    else if (!token.startsWith("<!")) text(state, token);
  }
  endTable(state);
  endParagraph(state);
  return state.out;
}
