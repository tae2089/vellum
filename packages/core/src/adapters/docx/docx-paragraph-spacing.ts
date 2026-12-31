import { findBalancedTagRange } from "./docx-paragraph-scan.js";

/** OOXML `<w:spacing>` before/after attributes use twips (`20 twips = 1pt`). */
export const DOCX_TWIPS_PER_PT = 20;

function toTwips(pt: number): number {
  return Math.max(0, Math.round(pt * DOCX_TWIPS_PER_PT));
}

function setSpacingAttr(tag: string, name: "w:before" | "w:after", value: number): string {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
  const attr = `${name}="${value}"`;
  if (re.test(tag)) return tag.replace(re, ` ${attr}`);
  if (tag.endsWith("/>")) return `${tag.slice(0, -2).trimEnd()} ${attr}/>`;
  const closeIdx = tag.indexOf(">");
  return closeIdx >= 0 ? `${tag.slice(0, closeIdx)} ${attr}${tag.slice(closeIdx)}` : tag;
}

function buildSpacingTag(existing: string, beforePt?: number, afterPt?: number): string {
  let tag = existing || "<w:spacing/>";
  if (beforePt !== undefined && Number.isFinite(beforePt)) {
    tag = setSpacingAttr(tag, "w:before", toTwips(beforePt));
  }
  if (afterPt !== undefined && Number.isFinite(afterPt)) {
    tag = setSpacingAttr(tag, "w:after", toTwips(afterPt));
  }
  return tag;
}

function replaceTopLevelSpacingInPPr(
  pPrInner: string,
  beforePt?: number,
  afterPt?: number,
): { next: string; replaced: boolean } {
  const parts: string[] = [];
  let cursor = 0;
  let replaced = false;
  while (cursor < pPrInner.length) {
    const sp = findBalancedTagRange(pPrInner, "w:spacing", cursor);
    const chg = findBalancedTagRange(pPrInner, "w:pPrChange", cursor);
    if (chg && (!sp || chg.start < sp.start)) {
      parts.push(pPrInner.slice(cursor, chg.end));
      cursor = chg.end;
      continue;
    }
    if (!sp) {
      parts.push(pPrInner.slice(cursor));
      break;
    }
    parts.push(pPrInner.slice(cursor, sp.start));
    if (!replaced) {
      const existing = pPrInner.slice(sp.start, sp.end);
      parts.push(buildSpacingTag(existing, beforePt, afterPt));
      replaced = true;
    }
    cursor = sp.end;
  }
  return { next: parts.join(""), replaced };
}

/**
 * Updates or inserts `<w:spacing w:before="..." w:after="..."/>` in `<w:pPr>` while
 * preserving existing `w:line` / `w:lineRule` attributes and `<w:pPrChange>` history.
 */
export function applyParagraphSpacing(pPr: string, beforePt?: number, afterPt?: number): string {
  if (beforePt === undefined && afterPt === undefined) return pPr;
  const newTag = buildSpacingTag("", beforePt, afterPt);
  if (!pPr) return `<w:pPr>${newTag}</w:pPr>`;
  const selfClose = /^<w:pPr(\b[^>]*)?\/>$/.exec(pPr);
  if (selfClose) return `<w:pPr${selfClose[1] ?? ""}>${newTag}</w:pPr>`;
  const openMatch = /^<w:pPr(\b[^>]*)>/.exec(pPr);
  const closeIdx = pPr.lastIndexOf("</w:pPr>");
  if (!openMatch || closeIdx < openMatch[0].length) return pPr;
  const inner = pPr.slice(openMatch[0].length, closeIdx);
  const { next, replaced } = replaceTopLevelSpacingInPPr(inner, beforePt, afterPt);
  return `${openMatch[0]}${replaced ? next : `${next}${newTag}`}</w:pPr>`;
}
