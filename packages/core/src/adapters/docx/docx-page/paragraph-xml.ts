import { styleMathRuns } from "./math-runs.js";

/** Rewrites of a body paragraph before it is parsed, for content the parser has no form for. */

const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const note = (text: string) => `<w:r><w:t>[Unsupported ${text}]</w:t></w:r>`;

/** `w:fldSimple` page fields become the complex form, which the run parser computes (#2743). */
function expandSimplePageFields(xml: string): string {
  return xml.replace(
    /<w:fldSimple\b[^>]*\bw:instr=(["'])(\s*(?:PAGE|NUMPAGES)\b[\s\S]*?)\1[^>]*?(?:\/>|>([\s\S]*?)<\/w:fldSimple>)/g,
    (_, _quote: string, instr: string, inner = "") =>
      `${char("begin")}<w:r><w:instrText>${instr}</w:instrText></w:r>${char("separate")}${inner}${char("end")}`,
  );
}

/** Says where a subdocument (#2662) or SmartArt (#2488) would have been. */
function markOmitted(xml: string): string {
  return xml
    .replace(/<w:subDoc\b[^>]*\/>/g, note("subdocument"))
    .replace(/<w:drawing>(?:(?!<\/w:drawing>)[\s\S])*?<dgm:relIds\b[\s\S]*?<\/w:drawing>/g, () =>
      note("SmartArt").replace(/^<w:r>|<\/w:r>$/g, ""),
    );
}

/** An embedded object stores its preview the way legacy VML pictures do (#2489). */
function objectsAsPictures(xml: string): string {
  return xml.replace(/<(\/?)w:object\b[^>]*?(\/?)>/g, "<$1w:pict$2>");
}

/** `m:oMathPara` aligns itself, centered by default (#2652). */
function alignEquation(xml: string): string {
  if (!xml.includes("<m:oMathPara") || /<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<w:jc\b/.test(xml))
    return xml;
  const value = /<m:oMathParaPr>[\s\S]*?<m:jc\b[^>]*m:val="(\w+)"/.exec(xml)?.[1] ?? "center";
  const align = value === "left" || value === "right" ? value : "center";
  const jc = `<w:jc w:val="${align}"/>`;
  if (xml.includes("<w:pPr>")) return xml.replace("<w:pPr>", `<w:pPr>${jc}`);
  return xml.replace(/<w:p\b[^>]*>/, (open) => `${open}<w:pPr>${jc}</w:pPr>`);
}

/**
 * A link inside a text box would otherwise split the paragraph around it and break the box
 * apart (#2596). Its runs carry the relationship instead, for the box to read (#3425).
 */
function unwrapTextboxLinks(xml: string): string {
  return xml.replace(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g, (box) =>
    box
      .replace(
        /<w:hyperlink\b([^>]*[^>/])>([\s\S]*?)<\/w:hyperlink>/g,
        (whole, attrs: string, runs: string) => markRuns(attrs, runs) ?? whole,
      )
      .replace(/<\/?w:hyperlink\b[^>]*>/g, ""),
  );
}

/** Writes where a link goes into each of its runs: a relationship or a bookmark (#3718). */
function markRuns(attrs: string, runs: string): string | undefined {
  const id = /\br:id="([^"]*)"/.exec(attrs)?.[1];
  const anchor = /\bw:anchor="([^"]*)"/.exec(attrs)?.[1];
  const mark = id ? `r:id="${id}"` : anchor ? `w:anchor="${anchor}"` : undefined;
  if (!mark) return undefined;
  return runs.replace(/<w:r(?:\s[^>]*)?>/g, (open) => `${open}<w:boxLink ${mark}/>`);
}

export function prepareParagraphXml(xml: string): string {
  const plain = unwrapTextboxLinks(xml);
  const marked = objectsAsPictures(markOmitted(expandSimplePageFields(plain)));
  return styleMathRuns(alignEquation(marked));
}
