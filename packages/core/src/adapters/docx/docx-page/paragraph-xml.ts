import { getXmlAttr } from "../../office-xml-attributes.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { styleMathRuns } from "./math-runs.js";

/** Rewrites of a body paragraph before it is parsed, for content the parser has no form for. */

const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const note = (text: string) => `<w:r><w:t>[Unsupported ${text}]</w:t></w:r>`;

function replaceSpans(
  xml: string,
  reps: ReadonlyArray<{ start: number; end: number; value: string }>,
): string {
  if (reps.length === 0) return xml;
  let out = "";
  let cursor = 0;
  for (const rep of reps) {
    out += xml.slice(cursor, rep.start) + rep.value;
    cursor = rep.end;
  }
  return out + xml.slice(cursor);
}

/** `w:fldSimple` page fields become the complex form, which the run parser computes (#2743). */
function expandSimplePageFields(xml: string): string {
  const reps: Array<{ start: number; end: number; value: string }> = [];
  for (const m of matchBalancedTags(xml, ["w:fldSimple"])) {
    const instr = getXmlAttr(m.attrs, "w:instr");
    if (!instr || !/^\s*(?:PAGE|NUMPAGES)\b/.test(instr)) continue;
    reps.push({
      start: m.start,
      end: m.end,
      value: `${char("begin")}<w:r><w:instrText>${instr}</w:instrText></w:r>${char("separate")}${m.body}${char("end")}`,
    });
  }
  return replaceSpans(xml, reps);
}

/** Says where a subdocument (#2662) or SmartArt (#2488) would have been. */
function markOmitted(xml: string): string {
  const subReps = matchBalancedTags(xml, ["w:subDoc"]).map((m) => ({
    start: m.start,
    end: m.end,
    value: note("subdocument"),
  }));
  const withSub = replaceSpans(xml, subReps);
  const smartReps: Array<{ start: number; end: number; value: string }> = [];
  for (const m of matchBalancedTags(withSub, ["w:drawing"])) {
    if (matchBalancedTags(m.body, ["dgm:relIds"]).length > 0) {
      smartReps.push({
        start: m.start,
        end: m.end,
        value: note("SmartArt").replace(/^<w:r>|<\/w:r>$/g, ""),
      });
    }
  }
  return replaceSpans(withSub, smartReps);
}

/** An embedded object stores its preview the way legacy VML pictures do (#2489). */
function objectsAsPictures(xml: string): string {
  return xml.replace(/<(\/?)w:object\b[^>]*?(\/?)>/g, "<$1w:pict$2>");
}

/** `m:oMathPara` aligns itself, centered by default (#2652). */
function alignEquation(xml: string): string {
  if (matchBalancedTags(xml, ["m:oMathPara"]).length === 0) return xml;
  const pPr = matchBalancedTags(xml, ["w:pPr"])[0];
  if (pPr && matchBalancedTags(pPr.body, ["w:jc"]).length > 0) return xml;
  const mathPr = matchBalancedTags(xml, ["m:oMathParaPr"])[0]?.body ?? "";
  const jcNode = matchBalancedTags(mathPr, ["m:jc"])[0];
  const value = jcNode ? getXmlAttr(jcNode.attrs, "m:val") : null;
  const align = value === "left" || value === "right" ? value : "center";
  const jc = `<w:jc w:val="${align}"/>`;
  if (pPr) {
    const insertAt = pPr.openEnd;
    return `${xml.slice(0, insertAt)}${jc}${xml.slice(insertAt)}`;
  }
  const p = matchBalancedTags(xml, ["w:p"])[0];
  if (!p) return xml;
  return `${xml.slice(0, p.openEnd)}<w:pPr>${jc}</w:pPr>${xml.slice(p.openEnd)}`;
}

/**
 * A link inside a text box would otherwise split the paragraph around it and break the box
 * apart (#2596). Its runs carry the relationship instead, for the box to read (#3425).
 */
function unwrapTextboxLinks(xml: string): string {
  const boxReps: Array<{ start: number; end: number; value: string }> = [];
  for (const box of matchBalancedTags(xml, ["w:txbxContent"])) {
    const linkReps: Array<{ start: number; end: number; value: string }> = [];
    for (const link of matchBalancedTags(box.body, ["w:hyperlink"])) {
      const marked = markRuns(link.attrs, link.body);
      if (marked !== undefined) {
        linkReps.push({ start: link.start, end: link.end, value: marked });
      }
    }
    if (linkReps.length > 0) {
      boxReps.push({
        start: box.start,
        end: box.end,
        value: `${box.full.slice(0, box.openEnd - box.start)}${replaceSpans(box.body, linkReps)}</w:txbxContent>`,
      });
    }
  }
  return replaceSpans(xml, boxReps);
}

/** Writes where a link goes into each of its runs: a relationship or a bookmark (#3718). */
function markRuns(attrs: string, runs: string): string | undefined {
  const id = getXmlAttr(attrs, "r:id");
  const anchor = getXmlAttr(attrs, "w:anchor");
  const mark = id ? `r:id="${id}"` : anchor ? `w:anchor="${anchor}"` : undefined;
  if (!mark) return undefined;
  const runReps = matchBalancedTags(runs, ["w:r"]).map((r) => ({
    start: r.openEnd,
    end: r.openEnd,
    value: `<w:boxLink ${mark}/>`,
  }));
  return replaceSpans(runs, runReps);
}

export function prepareParagraphXml(xml: string): string {
  const plain = unwrapTextboxLinks(xml);
  const marked = objectsAsPictures(markOmitted(expandSimplePageFields(plain)));
  return styleMathRuns(alignEquation(marked));
}
