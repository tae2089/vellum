import type { DocxRelationship } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";
import { CELL_BREAK, edges, tableRows } from "./header/table-mark.js";

/**
 * Formatting, pictures and borders travel inside the header template as private marks, the
 * way links do; layout turns them back (#2511).
 */
export const HEADER_MARK =
  /\uE002([^\uE003]*)\uE003|\uE005([^\uE006]*)\uE006|\uE008([^\uE009]*)\uE009|\uE00A([^\uE00B]*)\uE00B/g;

export { CELL_BREAK };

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
  // The wrap is kept for layout, which makes room in the body for it (#3465).
  const wrap =
    /<wp:wrap(Square|Tight|Through|TopAndBottom)\b(?:[^>]*\/>|[\s\S]*?<\/wp:wrap\1>)/.exec(
      run,
    )?.[0] ?? "<wp:wrapNone/>";
  const floating = anchor ? encodeURIComponent(`${anchor}${position}${wrap}</wp:anchor>`) : "";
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
