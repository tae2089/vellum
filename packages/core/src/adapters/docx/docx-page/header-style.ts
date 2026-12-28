import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

const MAX_STYLE_DEPTH = 16;
/** The run properties a header shows. */
const SHOWN = ["b", "i", "u", "color", "sz"];

const property = (rPr: string, tag: string) =>
  new RegExp(`<w:${tag}\\b[^>]*?(?:/>|>)`).exec(rPr)?.[0];

const runProperties = (xml: string) =>
  matchTagBlocks(xml.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/g, ""), "w:rPr")[0]?.body ?? "";

/** What a style and its `basedOn` chain state for a run, the nearest one winning. */
function styleChain(styles: Map<string, string>, styleId: string | undefined): string[] {
  const chain: string[] = [];
  let id: string | null | undefined = styleId;
  for (let depth = 0; id && depth < MAX_STYLE_DEPTH; depth++) {
    const body: string | undefined = styles.get(id);
    if (body === undefined) break;
    chain.push(runProperties(body));
    id = getXmlAttr(matchTagBlocks(body, "w:basedOn")[0]?.header ?? "", "w:val");
  }
  return chain;
}

/** Adds to a run what its styles state and the run itself does not; earlier sources win. */
function inherit(run: string, sources: string[]): string {
  const own = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "";
  const added = SHOWN.filter((tag) => !property(own, tag))
    .map((tag) => sources.map((source) => property(source, tag)).find(Boolean) ?? "")
    .join("");
  if (!added) return run;
  if (run.includes("</w:rPr>")) return run.replace("</w:rPr>", `${added}</w:rPr>`);
  return run.replace(/^<w:r(?:\s[^>]*)?>/, (open) => `${open}<w:rPr>${added}</w:rPr>`);
}

function readStyles(stylesXml: string) {
  const styles = new Map<string, string>();
  let normal: string | undefined;
  for (const style of matchTagBlocks(stylesXml, "w:style")) {
    const id = getXmlAttr(style.header, "w:styleId") ?? "";
    styles.set(id, style.body);
    const isDefault = /^(?:1|true|on)$/.test(getXmlAttr(style.header, "w:default") ?? "");
    if (isDefault && getXmlAttr(style.header, "w:type") === "paragraph") normal = id;
  }
  const defaults = runProperties(matchTagBlocks(stylesXml, "w:rPrDefault")[0]?.body ?? "");
  return { styles, normal, defaults };
}

const styleOf = (xml: string, tag: string) =>
  new RegExp(`<w:${tag}\\b[^>]*w:val="([^"]*)"`).exec(xml)?.[1];

/**
 * Writes onto each header run what its character style, its paragraph style (or the default
 * one) and the document defaults state (#3423, #3710).
 */
export function inheritHeaderStyles(xml: string, stylesXml: string): string {
  if (!stylesXml) return xml;
  const { styles, normal, defaults } = readStyles(stylesXml);
  return xml.replace(/<w:p(?:\s[^>]*[^>/])?>[\s\S]*?<\/w:p>/g, (paragraph) => {
    const own = styleChain(styles, styleOf(paragraph, "pStyle") ?? normal);
    return paragraph.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (run) =>
      inherit(run, [...styleChain(styles, styleOf(run, "rStyle")), ...own, defaults]),
    );
  });
}
