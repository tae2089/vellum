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

export function prepareParagraphXml(xml: string): string {
  return alignEquation(objectsAsPictures(markOmitted(expandSimplePageFields(xml))));
}
