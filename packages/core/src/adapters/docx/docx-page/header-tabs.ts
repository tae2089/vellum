import type { DocxTabStop } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseTabStops } from "../docx-xml.js";

/** A header tab stop; `relative` stops (`w:ptab`) measure `posPt` in text widths. */
export type HeaderTab = DocxTabStop & { relative?: boolean };

const MAX_STYLE_DEPTH = 16;

/** `pPr` blocks of a paragraph style and its `basedOn` chain, base first. */
function styleProperties(stylesXml: string, styleId: string): string[] {
  const styles = new Map(
    matchTagBlocks(stylesXml, "w:style").map((s) => [getXmlAttr(s.header, "w:styleId"), s.body]),
  );
  const chain: string[] = [];
  let id: string | null = styleId;
  while (id && chain.length < MAX_STYLE_DEPTH) {
    const body: string | undefined = styles.get(id);
    if (body === undefined) break;
    chain.unshift(matchTagBlocks(body, "w:pPr")[0]?.body ?? "");
    id = getXmlAttr(matchTagBlocks(body, "w:basedOn")[0]?.header ?? "", "w:val");
  }
  return chain;
}

function positionTabStops(paragraph: string): HeaderTab[] {
  return [...paragraph.matchAll(/<w:ptab\b[^>]*>/g)].flatMap((match) => {
    const align = getXmlAttr(match[0], "w:alignment");
    if (align !== "center" && align !== "right") return [];
    return [{ align, posPt: align === "center" ? 0.5 : 1, relative: true }];
  });
}

/** Tab stops of one header paragraph: style chain first, then the paragraph's own (#2510). */
export function headerTabStops(paragraph: string, stylesXml: string): HeaderTab[] {
  const pPr = matchTagBlocks(paragraph, "w:pPr")[0]?.body ?? "";
  const styleId = getXmlAttr(matchTagBlocks(pPr, "w:pStyle")[0]?.header ?? "", "w:val");
  const stops = new Map<number, HeaderTab>();
  for (const props of [...(styleId ? styleProperties(stylesXml, styleId) : []), pPr]) {
    for (const tab of matchTagBlocks(props, "w:tab")) {
      if (getXmlAttr(tab.header, "w:val") === "clear")
        stops.delete(Number(getXmlAttr(tab.header, "w:pos")) / 20);
    }
    for (const tab of parseTabStops(props) ?? []) if (!tab.bar) stops.set(tab.posPt, tab);
  }
  const fixed = [...stops.values()].sort((a, b) => a.posPt - b.posPt);
  return [...fixed, ...positionTabStops(paragraph)];
}
