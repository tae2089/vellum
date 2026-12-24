import {
  DEFAULT_PAGE_SETUP,
  type DocxAlign,
  type DocxComment,
  type DocxPageSetup,
  type DocxRelationship,
  type DocxStyleDef,
} from "./docx-types.js";

export function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll("&amp;", "&");
}

export function getXmlAttr(header: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b${escaped}="([^"]*)"`).exec(header);
  return match ? decodeXmlEntities(match[1] ?? "") : null;
}

export interface XmlBlock {
  header: string;
  body: string;
  full: string;
  start: number;
  end: number;
}

function findMatchingCloseStart(
  xml: string,
  openToken: string,
  closeToken: string,
  from: number,
): number {
  let depth = 1;
  let scan = from;
  while (depth > 0 && scan < xml.length) {
    const nextOpen = xml.indexOf(openToken, scan);
    const nextClose = xml.indexOf(closeToken, scan);
    if (nextClose < 0) return -1;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const ch = xml[nextOpen + openToken.length];
      const openGt = xml.indexOf(">", nextOpen + openToken.length);
      if ((!ch || /[\s>/]/.test(ch)) && openGt >= 0) {
        const hdr = xml.slice(nextOpen + openToken.length, openGt);
        if (!hdr.trimEnd().endsWith("/")) depth += 1;
        scan = openGt + 1;
      } else {
        scan = nextOpen + openToken.length;
      }
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    scan = nextClose + closeToken.length;
  }
  return -1;
}

export function matchTagBlocks(xml: string, tag: string): XmlBlock[] {
  const blocks: XmlBlock[] = [];
  const openToken = `<${tag}`;
  const closeToken = `</${tag}>`;
  let cursor = 0;

  while (cursor < xml.length) {
    const start = xml.indexOf(openToken, cursor);
    if (start < 0) break;
    const afterName = xml[start + openToken.length];
    if (afterName && !/[\s>/]/.test(afterName)) {
      cursor = start + openToken.length;
      continue;
    }
    const gt = xml.indexOf(">", start + openToken.length);
    if (gt < 0) break;
    const rawHeader = xml.slice(start + openToken.length, gt);
    if (rawHeader.trimEnd().endsWith("/")) {
      const end = gt + 1;
      blocks.push({
        header: rawHeader.trimEnd().slice(0, -1),
        body: "",
        full: xml.slice(start, end),
        start,
        end,
      });
      cursor = end;
      continue;
    }
    const closeStart = findMatchingCloseStart(xml, openToken, closeToken, gt + 1);
    if (closeStart < 0) break;
    const end = closeStart + closeToken.length;
    blocks.push({
      header: rawHeader,
      body: xml.slice(gt + 1, closeStart),
      full: xml.slice(start, end),
      start,
      end,
    });
    cursor = end;
  }
  return blocks;
}

export function extractPlainText(xml: string): string {
  const parts: string[] = [];
  for (const t of matchTagBlocks(xml, "w:t")) {
    parts.push(decodeXmlEntities(t.body));
  }
  return parts.join("").trim();
}

export function normalizeHexColor(value: string | null): string | null {
  if (!value || value.toLowerCase() === "auto") return null;
  const clean = value.replace(/^#/, "").trim();
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : null;
}

export function parseAlign(value: string | null): DocxAlign | undefined {
  switch (value?.toLowerCase()) {
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
      return "justify";
    case "left":
    case "start":
      return "left";
    default:
      return undefined;
  }
}

export function parseRelationships(xml: string): Map<string, DocxRelationship> {
  const rels = new Map<string, DocxRelationship>();
  for (const block of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(block.header, "Id");
    const target = getXmlAttr(block.header, "Target");
    const type = getXmlAttr(block.header, "Type") ?? "";
    if (id && target) {
      rels.set(id, { target, type });
    }
  }
  return rels;
}

function headingFromStyle(styleId: string, name: string): number | null {
  const combined = `${styleId} ${name}`.toLowerCase();
  if (/\btitle\b/.test(combined) && !/\bsubtitle\b/.test(combined)) return 1;
  if (/\bsubtitle\b/.test(combined)) return 2;
  const match = /heading\s*(\d+)/.exec(combined);
  if (match) {
    return Math.min(6, Math.max(1, Number.parseInt(match[1] ?? "1", 10)));
  }
  return null;
}

export function parseStyles(xml: string): Map<string, DocxStyleDef> {
  const styles = new Map<string, DocxStyleDef>();
  for (const block of matchTagBlocks(xml, "w:style")) {
    const id = getXmlAttr(block.header, "w:styleId");
    if (!id) continue;
    const nameBlock = matchTagBlocks(block.body, "w:name")[0];
    const name = nameBlock ? (getXmlAttr(nameBlock.header, "w:val") ?? "") : "";
    const rPr = matchTagBlocks(block.body, "w:rPr")[0]?.body ?? "";
    const pPr = matchTagBlocks(block.body, "w:pPr")[0]?.body ?? "";
    const szVal = matchTagBlocks(rPr, "w:sz")[0];
    const sz = szVal ? getXmlAttr(szVal.header, "w:val") : null;
    const colorBlock = matchTagBlocks(rPr, "w:color")[0];
    const jcBlock = matchTagBlocks(pPr, "w:jc")[0];
    const bold = matchTagBlocks(rPr, "w:b").some(
      (b) => getXmlAttr(b.header, "w:val")?.toLowerCase() !== "false",
    );
    styles.set(id, {
      headingLevel: headingFromStyle(id, name),
      fontSize: sz ? Math.max(6, Number.parseInt(sz, 10) / 2) : undefined,
      bold: bold || undefined,
      color:
        normalizeHexColor(colorBlock ? getXmlAttr(colorBlock.header, "w:val") : null) ?? undefined,
      align: parseAlign(jcBlock ? getXmlAttr(jcBlock.header, "w:val") : null),
    });
  }
  return styles;
}

export function parseNumbering(xml: string): Map<string, "bullet" | "decimal"> {
  const abstractFmts = new Map<string, "bullet" | "decimal">();
  for (const abs of matchTagBlocks(xml, "w:abstractNum")) {
    const id = getXmlAttr(abs.header, "w:abstractNumId");
    if (!id) continue;
    const fmtBlock = matchTagBlocks(abs.body, "w:numFmt")[0];
    const fmtVal = fmtBlock ? getXmlAttr(fmtBlock.header, "w:val") : null;
    abstractFmts.set(id, fmtVal === "bullet" ? "bullet" : "decimal");
  }
  const numMap = new Map<string, "bullet" | "decimal">();
  for (const num of matchTagBlocks(xml, "w:num")) {
    const numId = getXmlAttr(num.header, "w:numId");
    const absRef = matchTagBlocks(num.body, "w:abstractNumId")[0];
    const absId = absRef ? getXmlAttr(absRef.header, "w:val") : null;
    if (numId && absId) {
      numMap.set(numId, abstractFmts.get(absId) ?? "bullet");
    }
  }
  return numMap;
}

export function parseComments(xml: string): DocxComment[] {
  const comments: DocxComment[] = [];
  for (const block of matchTagBlocks(xml, "w:comment")) {
    const id = getXmlAttr(block.header, "w:id") ?? String(comments.length);
    const author = getXmlAttr(block.header, "w:author") ?? "Word";
    const text = extractPlainText(block.body);
    if (text) {
      comments.push({ id, author, text });
    }
  }
  return comments;
}

export function parseSectPr(xml: string): DocxPageSetup {
  const sect = matchTagBlocks(xml, "w:sectPr").at(-1);
  if (!sect) return { ...DEFAULT_PAGE_SETUP };
  const pgSz = matchTagBlocks(sect.body, "w:pgSz")[0];
  const pgMar = matchTagBlocks(sect.body, "w:pgMar")[0];
  const twips = (block: XmlBlock | undefined, attr: string, fallback: number): number => {
    const raw = block ? getXmlAttr(block.header, attr) : null;
    const num = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(num) && num > 0 ? num / 20 : fallback;
  };
  return {
    widthPt: twips(pgSz, "w:w", DEFAULT_PAGE_SETUP.widthPt),
    heightPt: twips(pgSz, "w:h", DEFAULT_PAGE_SETUP.heightPt),
    marginTop: twips(pgMar, "w:top", DEFAULT_PAGE_SETUP.marginTop),
    marginRight: twips(pgMar, "w:right", DEFAULT_PAGE_SETUP.marginRight),
    marginBottom: twips(pgMar, "w:bottom", DEFAULT_PAGE_SETUP.marginBottom),
    marginLeft: twips(pgMar, "w:left", DEFAULT_PAGE_SETUP.marginLeft),
  };
}
