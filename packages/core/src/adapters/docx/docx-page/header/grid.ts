import { getXmlAttr, matchTagBlocks } from "../../docx-xml.js";

const MAX_STYLE_DEPTH = 16;

/** Carried in a header line that does not follow the document's line grid. */
export const OFF_GRID_MARK = "\uE00A!\uE00B";

function snapToGridOf(xml: string): boolean | undefined {
  const tag = /<w:snapToGrid\b[^>]*>/.exec(xml)?.[0];
  return tag ? !/w:val="(?:0|false|off)"/.test(tag) : undefined;
}

const pPrOf = (xml: string) => matchTagBlocks(xml, "w:pPr")[0]?.body ?? "";

/** The mark for a paragraph that, itself or by its styles, leaves the grid (#3427). */
export function offGridMark(paragraph: string, stylesXml: string): string {
  const pPr = pPrOf(paragraph);
  let snaps = snapToGridOf(pPr);
  let id = getXmlAttr(matchTagBlocks(pPr, "w:pStyle")[0]?.header ?? "", "w:val");
  const styles = new Map(
    matchTagBlocks(stylesXml, "w:style").map((style) => [
      getXmlAttr(style.header, "w:styleId"),
      style.body,
    ]),
  );
  for (let depth = 0; snaps === undefined && id && depth < MAX_STYLE_DEPTH; depth++) {
    const body: string | undefined = styles.get(id);
    if (body === undefined) break;
    snaps = snapToGridOf(pPrOf(body));
    id = getXmlAttr(matchTagBlocks(body, "w:basedOn")[0]?.header ?? "", "w:val");
  }
  return snaps === false ? OFF_GRID_MARK : "";
}
