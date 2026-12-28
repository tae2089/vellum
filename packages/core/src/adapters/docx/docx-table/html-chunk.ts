import { decodeXmlEntities } from "../../../xml-entities.js";
import { escapeXml } from "../docx-xml-utils.js";
import { elementStyle, type HtmlTextStyle } from "./html-style.js";

const TOGGLES: Record<string, "b" | "i" | "u"> = {
  b: "b",
  strong: "b",
  i: "i",
  em: "i",
  u: "u",
};
const BLOCKS = new Set(["p", "div", "li", "br", "h1", "h2", "h3", "h4", "h5", "h6"]);
const RUN_PROPS = { b: "<w:b/>", i: "<w:i/>", u: '<w:u w:val="single"/>' } as const;

interface Table {
  rows: string[][];
  cell?: string;
}

interface Builder {
  out: string;
  runs: string;
  open: Record<"b" | "i" | "u", number>;
  /** The tables being written, the innermost last. */
  tables: Table[];
  /** Open elements that changed the colour or size, the innermost last. */
  styles: Array<{ name: string; style: HtmlTextStyle }>;
}

/** Adds a block to the cell being written, else to the body. */
function add(state: Builder, xml: string): void {
  const table = state.tables.at(-1);
  if (table?.cell === undefined) state.out += xml;
  else table.cell += xml;
}

function endParagraph(state: Builder): void {
  const runs = state.runs;
  state.runs = "";
  if (runs.trim()) add(state, `<w:p>${runs}</w:p>`);
}

function endCell(state: Builder): void {
  endParagraph(state);
  const table = state.tables.at(-1);
  if (table?.cell === undefined) return;
  // A cell ends with a paragraph, also after a table inside it.
  const body = table.cell.endsWith("</w:p>") ? table.cell : `${table.cell}<w:p/>`;
  table.rows.at(-1)?.push(`<w:tc>${body}</w:tc>`);
  table.cell = undefined;
}

function endTable(state: Builder): void {
  endCell(state);
  const rows = state.tables.pop()?.rows.filter((row) => row.length > 0) ?? [];
  if (rows.length === 0) return;
  const columns = Math.max(...rows.map((row) => row.length));
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((edge) => `<w:${edge} w:val="single" w:sz="4"/>`)
    .join("");
  const grid = '<w:gridCol w:w="2400"/>'.repeat(columns);
  const body = rows.map((row) => `<w:tr>${row.join("")}</w:tr>`).join("");
  add(
    state,
    `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`,
  );
}

/** Tables nest as deep as the engine lays them out; deeper ones are flattened. */
const MAX_DEPTH = 8;

function tableTag(state: Builder, name: string, closing: boolean): void {
  if (name === "table") {
    if (closing) endTable(state);
    else {
      endParagraph(state);
      if (state.tables.length < MAX_DEPTH) state.tables.push({ rows: [] });
    }
    return;
  }
  const table = state.tables.at(-1);
  if (!table) {
    endParagraph(state);
    return;
  }
  endCell(state);
  if (closing) return;
  if (name === "tr") table.rows.push([]);
  else {
    if (table.rows.length === 0) table.rows.push([]);
    table.cell = "";
  }
}

const VOID = new Set(["br", "img", "hr", "meta", "link", "input", "col"]);

function styleTag(state: Builder, name: string, closing: boolean, token: string): void {
  if (VOID.has(name) || token.endsWith("/>")) return;
  if (closing) {
    const at = state.styles.map((entry) => entry.name).lastIndexOf(name);
    if (at >= 0) state.styles.length = at;
    return;
  }
  state.styles.push({ name, style: elementStyle(token, state.styles.at(-1)?.style ?? {}) });
}

function tag(state: Builder, name: string, closing: boolean, token: string): void {
  const toggle = TOGGLES[name];
  if (toggle) state.open[toggle] = Math.max(0, state.open[toggle] + (closing ? -1 : 1));
  else if (name === "table" || name === "tr" || name === "td" || name === "th")
    tableTag(state, name, closing);
  else if (BLOCKS.has(name)) endParagraph(state);
  styleTag(state, name, closing, token);
}

function text(state: Builder, raw: string): void {
  const value = decodeXmlEntities(raw.replace(/&nbsp;/g, " ")).replace(/\s+/g, " ");
  if (!value.trim() && !state.runs) return;
  const { color, halfPoints } = state.styles.at(-1)?.style ?? {};
  const props = [
    ...(["b", "i", "u"] as const).filter((key) => state.open[key] > 0).map((key) => RUN_PROPS[key]),
    color ? `<w:color w:val="${color}"/>` : "",
    halfPoints ? `<w:sz w:val="${halfPoints}"/>` : "",
  ].join("");
  state.runs += `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
}

/**
 * WordprocessingML for an HTML `altChunk` (#2492): paragraphs, bold, italic,
 * underline, tables, and the colour and size of inline styles. Other markup only contributes
 * its text.
 */
export function htmlChunkToWordXml(raw: string): string {
  const state: Builder = { out: "", runs: "", open: { b: 0, i: 0, u: 0 }, tables: [], styles: [] };
  const html = raw
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  for (const [token, slash, name] of html.matchAll(
    /<(\/?)([a-z][a-z0-9]*)[^>]*>|<![^>]*>|[^<]+|</gi,
  )) {
    if (name) tag(state, name.toLowerCase(), slash === "/", token);
    else if (!token.startsWith("<!")) text(state, token);
  }
  while (state.tables.length > 0) endTable(state);
  endParagraph(state);
  return state.out;
}
