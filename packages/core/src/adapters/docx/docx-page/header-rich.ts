import type { DocxRelationship } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

/**
 * Formatting, pictures and borders travel inside the header template as private marks, the
 * way links do; layout turns them back (#2511).
 */
export const HEADER_MARK =
  /\uE002([^\uE003]*)\uE003|\uE005([^\uE006]*)\uE006|\uE008([^\uE009]*)\uE009|\uE00A([^\uE00B]*)\uE00B/g;

/** Starts a new line inside a table cell. */
export const CELL_BREAK = "\uE00C";

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

const off = (rPr: string, tag: string) =>
  new RegExp(`<w:${tag}\\b[^>]*w:val="(?:0|false|off|none)"`).test(rPr);
const on = (rPr: string, tag: string) => new RegExp(`<w:${tag}\\b`).test(rPr) && !off(rPr, tag);

/** `b;i;u;color;size` of the formatting a run states. */
function runFormat(rPr: string): string {
  const flags = ["b", "i", "u"].map((tag) => (on(rPr, tag) ? "1" : ""));
  const color = /<w:color\b[^>]*w:val="([0-9a-fA-F]{6})"/.exec(rPr)?.[1] ?? "";
  const half = /<w:sz\b[^>]*w:val="(\d+)"/.exec(rPr)?.[1];
  const values = [...flags, color.toLowerCase(), half ? `${Number(half) / 2}` : ""];
  return values.some(Boolean) ? values.join(";") : "";
}

/** A picture run becomes a mark with its part path and size in points. */
function pictureMark(run: string, rels?: ReadonlyMap<string, DocxRelationship>): string {
  const id = /<a:blip\b[^>]*r:embed="([^"]+)"/.exec(run)?.[1];
  const target = rels?.get(id ?? "")?.target;
  const extent = /<wp:extent\b[^>]*>/.exec(run)?.[0];
  if (!target || !extent) return "";
  const points = (name: string) => (Number(getXmlAttr(extent, name)) || 0) / 12700;
  const path = `word/${target.replace(/^\/?(?:word\/|\.\.\/)?/, "")}`;
  // A floating picture keeps its anchor, so layout can place it outside the line.
  const anchor = /<wp:anchor\b[^>]*>/.exec(run)?.[0];
  const position = run.match(/<wp:position([HV])\b[\s\S]*?<\/wp:position\1>/g)?.join("") ?? "";
  const floating = anchor
    ? encodeURIComponent(`${anchor}${position}<wp:wrapNone/></wp:anchor>`)
    : "";
  return text(`\uE008${path}|${points("cx")}|${points("cy")}|${floating}\uE009`);
}

function markRuns(xml: string, rels?: ReadonlyMap<string, DocxRelationship>): string {
  return xml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (run) => {
    if (run.includes("<a:blip")) return pictureMark(run, rels) || run;
    const format = runFormat(/<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "");
    // A field's number is drawn with the format of the run that opens it.
    if (!format || !/<w:(?:t|fldChar)\b/.test(run)) return run;
    return `${text(`\uE005${format}\uE006`)}${run}${text("\uE005\uE006")}`;
  });
}

/** `side:color:size` for each visible border edge. */
function edges(borders: string, sides: string[]): string[] {
  return sides.flatMap((side) => {
    const header = new RegExp(`<w:${side}\\b[^>]*>`).exec(borders)?.[0];
    if (!header || /w:val="(?:none|nil)"/.test(header)) return [];
    const color = /w:color="([0-9a-fA-F]{6})"/.exec(header)?.[1]?.toLowerCase() ?? "000000";
    const size = (Number(getXmlAttr(header, "w:sz")) || 4) / 8;
    return [`${side}:${color}:${size}`];
  });
}

/** Each table row becomes a paragraph with a tab stop at the start of every cell. */
function tableRows(table: string): string {
  const widths = [...table.matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)].map((m) => Number(m[1]));
  const borders = matchTagBlocks(table, "w:tblBorders")[0]?.body ?? "";
  const lines = edges(borders, ["top", "bottom", "left", "right", "insideV"]);
  const grid = widths.length ? `${widths.map((w) => w / 20).join(",")}|${lines.join(",")}` : "";
  const start = (cell: number) => widths.slice(0, cell).reduce((sum, w) => sum + w, 0);
  const stops = widths
    .slice(1)
    .map((_, i) => `<w:tab w:val="left" w:pos="${start(i + 1)}"/>`)
    .join("");
  return matchTagBlocks(table, "w:tr")
    .map((row) => {
      const cells = matchTagBlocks(row.body, "w:tc").map((cell) =>
        matchTagBlocks(cell.body, "w:p")
          .map((paragraph) =>
            matchTagBlocks(paragraph.body, "w:r")
              .map((run) => run.full)
              .join(""),
          )
          .join(text(CELL_BREAK)),
      );
      const mark = grid ? text(`\uE00A${grid}\uE00B`) : "";
      return `<w:p><w:pPr><w:tabs>${stops}</w:tabs></w:pPr>${mark}${cells.join("<w:r><w:tab/></w:r>")}</w:p>`;
    })
    .join("");
}

function markParagraphBorders(xml: string): string {
  return xml.replace(/<w:pBdr>([\s\S]*?)<\/w:pBdr>([\s\S]*?<\/w:pPr>)/g, (_, borders, rest) => {
    const lines = edges(borders, ["top", "bottom", "left", "right"]);
    return lines.length ? `${rest}${text(`\uE00A|${lines.join(",")}\uE00B`)}` : rest;
  });
}

export function markHeaderContent(
  xml: string,
  rels?: ReadonlyMap<string, DocxRelationship>,
): string {
  let out = xml;
  for (const table of matchTagBlocks(xml, "w:tbl"))
    out = out.replace(table.full, () => tableRows(table.full));
  return markRuns(markParagraphBorders(out), rels);
}
