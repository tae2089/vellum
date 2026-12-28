import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

const MAX_STYLE_DEPTH = 16;
/** The run properties a header shows. */
const SHOWN = ["b", "i", "u", "color", "sz"];

const property = (rPr: string, tag: string) =>
  new RegExp(`<w:${tag}\\b[^>]*?(?:/>|>)`).exec(rPr)?.[0];

/** What the style and its `basedOn` chain state for a run, the nearest one winning. */
function styleRunProperties(styles: Map<string, string>, styleId: string): string {
  const stated = new Map<string, string>();
  let id: string | null = styleId;
  for (let depth = 0; id && depth < MAX_STYLE_DEPTH; depth++) {
    const body: string | undefined = styles.get(id);
    if (body === undefined) break;
    const own = matchTagBlocks(body.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/g, ""), "w:rPr")[0]?.body;
    for (const tag of SHOWN) {
      const found = property(own ?? "", tag);
      if (found && !stated.has(tag)) stated.set(tag, found);
    }
    id = getXmlAttr(matchTagBlocks(body, "w:basedOn")[0]?.header ?? "", "w:val");
  }
  return [...stated.values()].join("");
}

/** Adds to a run what its paragraph style states and the run itself does not. */
function inherit(run: string, inherited: string): string {
  const own = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "";
  const added = SHOWN.filter((tag) => !property(own, tag))
    .map((tag) => property(inherited, tag) ?? "")
    .join("");
  if (!added) return run;
  if (run.includes("</w:rPr>")) return run.replace("</w:rPr>", `${added}</w:rPr>`);
  return run.replace(/^<w:r(?:\s[^>]*)?>/, (open) => `${open}<w:rPr>${added}</w:rPr>`);
}

/** Writes the run formatting of each header paragraph's style onto its runs (#3423). */
export function inheritHeaderStyles(xml: string, stylesXml: string): string {
  if (!stylesXml || !xml.includes("<w:pStyle")) return xml;
  const styles = new Map(
    matchTagBlocks(stylesXml, "w:style").map((style) => [
      getXmlAttr(style.header, "w:styleId") ?? "",
      style.body,
    ]),
  );
  return xml.replace(/<w:p(?:\s[^>]*[^>/])?>[\s\S]*?<\/w:p>/g, (paragraph) => {
    const styleId = /<w:pStyle\b[^>]*w:val="([^"]*)"/.exec(paragraph)?.[1];
    const inherited = styleId ? styleRunProperties(styles, styleId) : "";
    if (!inherited) return paragraph;
    return paragraph.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (run) => inherit(run, inherited));
  });
}
