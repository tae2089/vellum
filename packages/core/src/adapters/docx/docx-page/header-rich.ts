import { matchBalancedTags } from "../../office-xml-balance.js";
import type { DocxRelationship } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, readToggle } from "../docx-xml.js";
import { CELL_BREAK, edges, tableRows } from "./header/table-mark.js";

/**
 * Formatting, pictures and borders travel inside the header template as private marks, the
 * way links do; layout turns them back (#2511).
 */
export const HEADER_MARK =
  /\uE002([^\uE003]*)\uE003|\uE005([^\uE006]*)\uE006|\uE008([^\uE009]*)\uE009|\uE00A([^\uE00B]*)\uE00B/g;

export { CELL_BREAK };

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

function readAttr(xml: string, tag: string, attr: string): string | null {
  const match = matchBalancedTags(xml, [tag])[0];
  return match ? getXmlAttr(match.attrs, attr) : null;
}

/** `b;i;u;color;size` of the formatting a run states. */
function runFormat(rPr: string): string {
  const flags = ["w:b", "w:i", "w:u"].map((tag) => (readToggle(rPr, tag) === true ? "1" : ""));
  const colorRaw = readAttr(rPr, "w:color", "w:val") ?? "";
  const color = /^[0-9a-fA-F]{6}$/.test(colorRaw) ? colorRaw.toLowerCase() : "";
  const halfRaw = readAttr(rPr, "w:sz", "w:val");
  const half = halfRaw && /^\d+$/.test(halfRaw) ? Number(halfRaw) : 0;
  const values = [...flags, color, half ? `${half / 2}` : ""];
  return values.some(Boolean) ? values.join(";") : "";
}

/** A picture run becomes a mark with its part path and size in points. */
function pictureMark(run: string, rels?: ReadonlyMap<string, DocxRelationship>): string {
  const id = readAttr(run, "a:blip", "r:embed");
  const target = rels?.get(id ?? "")?.target;
  const extent = matchBalancedTags(run, ["wp:extent"])[0];
  if (!target || !extent) return "";
  const points = (name: string) => (Number(getXmlAttr(extent.attrs, name)) || 0) / 12700;
  const path = `word/${target.replace(/^\/?(?:word\/|\.\.\/)?/, "")}`;
  // A floating picture keeps its anchor, so layout can place it outside the line.
  const anchor = matchBalancedTags(run, ["wp:anchor"])[0];
  const floating = anchor
    ? encodeURIComponent(
        `<wp:anchor${anchor.attrs}>${matchBalancedTags(anchor.body, [
          "wp:positionH",
          "wp:positionV",
        ])
          .map((m) => m.full)
          .join("")}${
          matchBalancedTags(anchor.body, [
            "wp:wrapSquare",
            "wp:wrapTight",
            "wp:wrapThrough",
            "wp:wrapTopAndBottom",
          ])[0]?.full ?? "<wp:wrapNone/>"
        }</wp:anchor>`,
      )
    : "";
  return text(`\uE008${path}|${points("cx")}|${points("cy")}|${floating}\uE009`);
}

function replaceSpans(
  xml: string,
  replacements: Array<{ start: number; end: number; value: string }>,
) {
  if (replacements.length === 0) return xml;
  let out = "";
  let cursor = 0;
  for (const rep of replacements) {
    out += xml.slice(cursor, rep.start) + rep.value;
    cursor = rep.end;
  }
  return out + xml.slice(cursor);
}

function markRuns(xml: string, rels?: ReadonlyMap<string, DocxRelationship>): string {
  const reps: Array<{ start: number; end: number; value: string }> = [];
  for (const match of matchBalancedTags(xml, ["w:r"])) {
    const run = match.full;
    if (matchBalancedTags(match.body, ["a:blip"]).length > 0) {
      const pic = pictureMark(match.body, rels);
      if (pic) reps.push({ start: match.start, end: match.end, value: pic });
      continue;
    }
    const rPr = matchBalancedTags(match.body, ["w:rPr"])[0]?.body ?? "";
    const format = runFormat(rPr);
    const hasTextOrField = matchBalancedTags(match.body, ["w:t", "w:fldChar"]).length > 0;
    if (!format || !hasTextOrField) continue;
    reps.push({
      start: match.start,
      end: match.end,
      value: `${text(`\uE005${format}\uE006`)}${run}${text("\uE005\uE006")}`,
    });
  }
  return replaceSpans(xml, reps);
}

function markParagraphBorders(xml: string): string {
  const reps: Array<{ start: number; end: number; value: string }> = [];
  for (const pPr of matchBalancedTags(xml, ["w:pPr"])) {
    const pBdr = matchBalancedTags(pPr.body, ["w:pBdr"])[0];
    if (!pBdr) continue;
    const lines = edges(pBdr.body, ["top", "bottom", "left", "right"]);
    const stripped = pPr.body.slice(0, pBdr.start) + pPr.body.slice(pBdr.end);
    const open = pPr.full.slice(0, pPr.openEnd - pPr.start);
    const suffix = lines.length ? text(`\uE00A|${lines.join(",")}\uE00B`) : "";
    reps.push({ start: pPr.start, end: pPr.end, value: `${open}${stripped}</w:pPr>${suffix}` });
  }
  return replaceSpans(xml, reps);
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
