import { type BalancedTagMatch, matchBalancedTags } from "../office-xml-balance.js";
import {
  type ChangeDecider,
  isDocxParagraphEmpty,
  resolvePPrMarkers,
  resolveTrPrMarkers,
  SECT_PR_RE,
  transformInlineChanges,
} from "./docx-review-markers.js";

interface ParagraphItem {
  kind: "p";
  attrs: string;
  pPrXml: string;
  restXml: string;
  mergeNext: boolean;
  removedContent: boolean;
  hadSectionBreak: boolean;
  gapAfter: string;
  dropped: boolean;
}

interface TableItem {
  kind: "tbl";
  xml: string;
  gapAfter: string;
  dropped: boolean;
}

type ContainerItem = ParagraphItem | TableItem;

function buildParagraphItem(
  match: BalancedTagMatch,
  gapAfter: string,
  decide: ChangeDecider,
): ParagraphItem {
  if (match.selfClosing) {
    return {
      kind: "p",
      attrs: match.attrs,
      pPrXml: "",
      restXml: "",
      mergeNext: false,
      removedContent: false,
      hadSectionBreak: false,
      gapAfter,
      dropped: false,
    };
  }
  const pPrMatch = matchBalancedTags(match.body, ["w:pPr"])[0];
  let pPrXml = "";
  let mergeNext = false;
  let hadSectionBreak = false;
  let rest = match.body;
  if (pPrMatch) {
    const resolvedPPr = resolvePPrMarkers(pPrMatch, decide);
    pPrXml = resolvedPPr.xml;
    mergeNext = resolvedPPr.mergeNext;
    hadSectionBreak = resolvedPPr.hadSectionBreak;
    rest = `${match.body.slice(0, pPrMatch.start)}${match.body.slice(pPrMatch.end)}`;
  }
  const inline = transformInlineChanges(rest, decide);
  return {
    kind: "p",
    attrs: match.attrs,
    pPrXml,
    restXml: inline.xml,
    mergeNext,
    removedContent: inline.removedAny,
    hadSectionBreak,
    gapAfter,
    dropped: false,
  };
}

function mergeParagraphInto(
  curr: ParagraphItem,
  nextLive: ContainerItem | null,
): ContainerItem | null {
  if (nextLive && nextLive.kind === "p" && /^\s*$/.test(curr.gapAfter)) {
    nextLive.pPrXml = nextLive.pPrXml || curr.pPrXml;
    nextLive.restXml = `${curr.restXml}${nextLive.restXml}`;
    nextLive.hadSectionBreak = nextLive.hadSectionBreak || curr.hadSectionBreak;
    curr.dropped = true;
    return nextLive;
  }
  if (!curr.hadSectionBreak && isDocxParagraphEmpty(curr.restXml)) {
    curr.dropped = true;
    return /^\s*$/.test(curr.gapAfter) ? nextLive : null;
  }
  return curr;
}

function mergeParagraphItems(items: ContainerItem[]): void {
  let nextLive: ContainerItem | null = null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const curr = items[i];
    if (!curr) continue;
    if (curr.dropped) {
      if (!/^\s*$/.test(curr.gapAfter)) nextLive = null;
      continue;
    }
    if (curr.kind === "p" && curr.mergeNext) {
      nextLive = mergeParagraphInto(curr, nextLive);
    } else {
      nextLive = curr;
    }
  }
}

function serializeParagraph(item: ParagraphItem): string {
  if (item.pPrXml === "" && item.restXml === "") {
    return `<w:p${item.attrs}/>`;
  }
  return `<w:p${item.attrs}>${item.pPrXml}${item.restXml}</w:p>`;
}

function insertEmptyParagraphBeforeSectPr(xml: string): string {
  const sectIdx = xml.search(SECT_PR_RE);
  if (sectIdx >= 0) {
    return `${xml.slice(0, sectIdx)}<w:p/>${xml.slice(sectIdx)}`;
  }
  return `${xml}<w:p/>`;
}

function transformTableRow(row: BalancedTagMatch, decide: ChangeDecider): string | null {
  if (row.selfClosing) return row.full;
  const trPr = matchBalancedTags(row.body, ["w:trPr"])[0];
  let trPrXml = "";
  let bodyWithoutTrPr = row.body;
  if (trPr) {
    const resolved = resolveTrPrMarkers(trPr, decide);
    if (resolved.removeRow) return null;
    trPrXml = resolved.xml;
    bodyWithoutTrPr = `${row.body.slice(0, trPr.start)}${row.body.slice(trPr.end)}`;
  }
  const cells = matchBalancedTags(bodyWithoutTrPr, ["w:tc"]);
  if (cells.length === 0) {
    return `<w:tr${row.attrs}>${trPrXml}${transformInlineChanges(bodyWithoutTrPr, decide).xml}</w:tr>`;
  }
  const out: string[] = [];
  let cursor = 0;
  for (const tc of cells) {
    out.push(bodyWithoutTrPr.slice(cursor, tc.start));
    const tcBody = tc.selfClosing ? "" : transformContainer(tc.body, "tc", decide);
    out.push(`<w:tc${tc.attrs}>${tcBody}</w:tc>`);
    cursor = tc.end;
  }
  out.push(bodyWithoutTrPr.slice(cursor));
  return `<w:tr${row.attrs}>${trPrXml}${out.join("")}</w:tr>`;
}

function transformTable(tbl: BalancedTagMatch, decide: ChangeDecider): string {
  if (tbl.selfClosing) return tbl.full;
  const rows = matchBalancedTags(tbl.body, ["w:tr"]);
  if (rows.length === 0) {
    return `<w:tbl${tbl.attrs}>${transformInlineChanges(tbl.body, decide).xml}</w:tbl>`;
  }
  const out: string[] = [];
  let cursor = 0;
  let keptRows = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const gap = tbl.body.slice(cursor, row.start);
    const updatedRow = transformTableRow(row, decide);
    if (updatedRow !== null) {
      out.push(gap, updatedRow);
      keptRows += 1;
    } else if (i === 0 || !/^\s*$/.test(gap)) {
      out.push(gap);
    }
    cursor = row.end;
  }
  out.push(tbl.body.slice(cursor));
  if (keptRows === 0) return "";
  return `<w:tbl${tbl.attrs}>${out.join("")}</w:tbl>`;
}

function collectContainerItems(
  xml: string,
  blocks: readonly BalancedTagMatch[],
  decide: ChangeDecider,
): { prefix: string; items: ContainerItem[]; removedAny: boolean } {
  const prefix = xml.slice(0, blocks[0]?.start ?? 0);
  const items: ContainerItem[] = [];
  let removedAny = false;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!block) continue;
    const nextStart = blocks[i + 1]?.start ?? xml.length;
    const gapAfter = xml.slice(block.end, nextStart);
    if (block.tag === "w:tbl") {
      const updated = transformTable(block, decide);
      if (updated === "") removedAny = true;
      items.push({ kind: "tbl", xml: updated, gapAfter, dropped: updated === "" });
    } else {
      items.push(buildParagraphItem(block, gapAfter, decide));
    }
  }
  return { prefix, items, removedAny };
}

function dropEmptiedParagraphs(items: ContainerItem[]): boolean {
  let removed = false;
  for (const item of items) {
    if (item.dropped) {
      removed = true;
      continue;
    }
    if (
      item.kind === "p" &&
      item.removedContent &&
      !item.hadSectionBreak &&
      isDocxParagraphEmpty(item.restXml)
    ) {
      item.dropped = true;
      removed = true;
    }
  }
  return removed;
}

function emitContainerXml(
  prefix: string,
  items: readonly ContainerItem[],
  kind: "root" | "body" | "tc",
  removedAny: boolean,
): string {
  const out: string[] = [prefix];
  let keptP = 0;
  let keptTbl = 0;
  for (const item of items) {
    if (item.dropped) {
      if (!/^\s*$/.test(item.gapAfter)) out.push(item.gapAfter);
      continue;
    }
    out.push(item.kind === "p" ? serializeParagraph(item) : item.xml, item.gapAfter);
    if (item.kind === "p") keptP += 1;
    else keptTbl += 1;
  }
  let result = out.join("");
  if (kind === "tc" && keptP === 0) return `${result}<w:p/>`;
  if (kind === "body" && keptP === 0 && keptTbl === 0 && removedAny) {
    result = insertEmptyParagraphBeforeSectPr(result);
  }
  return result;
}

function transformContainer(
  xml: string,
  kind: "root" | "body" | "tc",
  decide: ChangeDecider,
): string {
  const blocks = matchBalancedTags(xml, ["w:tbl", "w:p"]);
  if (blocks.length === 0) {
    const inline = transformInlineChanges(xml, decide).xml;
    return kind === "tc" ? `${inline}<w:p/>` : inline;
  }
  const collected = collectContainerItems(xml, blocks, decide);
  mergeParagraphItems(collected.items);
  const removedAny = dropEmptiedParagraphs(collected.items) || collected.removedAny;
  return emitContainerXml(collected.prefix, collected.items, kind, removedAny);
}

/**
 * Applies tracked-change decisions across inline runs, paragraph marks (`w:pPr/w:rPr/w:del|ins`),
 * empty paragraphs, table rows (`w:trPr/w:del|ins`), and container OOXML invariants (#1355, #1469).
 */
export function transformDocxTrackedChanges(documentXml: string, decide: ChangeDecider): string {
  const bodies = matchBalancedTags(documentXml, ["w:body"]);
  if (bodies.length === 0) {
    return transformContainer(documentXml, "root", decide);
  }
  const out: string[] = [];
  let cursor = 0;
  for (const body of bodies) {
    out.push(documentXml.slice(cursor, body.start));
    if (body.selfClosing) {
      out.push(body.full);
    } else {
      out.push(`<w:body${body.attrs}>${transformContainer(body.body, "body", decide)}</w:body>`);
    }
    cursor = body.end;
  }
  out.push(documentXml.slice(cursor));
  return out.join("");
}
