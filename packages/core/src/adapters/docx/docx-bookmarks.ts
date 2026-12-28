import type { NormalizedRect } from "../../types.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { DocxLayoutPage } from "./docx-layout-types.js";
import type { DocxRunBudget } from "./docx-run-limits.js";
import { type ParagraphSegment, parseHyperlinkFieldInstr } from "./docx-run-parser.js";
import { getXmlAttr } from "./docx-xml.js";

interface Context {
  rels: ReadonlyMap<string, { target: string }>;
  runBudget: DocxRunBudget;
  pendingBookmarks?: string[];
}

export function noteBookmark(ctx: Context, attrs: string) {
  const name = getXmlAttr(attrs, "w:name");
  if (name && name.length <= ctx.runBudget.maxHyperlinkLength) {
    ctx.pendingBookmarks ??= [];
    ctx.pendingBookmarks.push(name);
  }
}

function readRuns(ctx: Context, segments: ParagraphSegment[], read: () => void) {
  if (!ctx.pendingBookmarks) return read();
  const last = segments.at(-1);
  const previous = last?.kind === "runs" ? last.runs : undefined;
  const length = previous?.length ?? 0;
  const start = segments.length;
  read();
  let run = previous?.[length];
  for (let i = start; !run && i < segments.length; i++) {
    const segment = segments[i];
    if (segment?.kind === "runs") run = segment.runs[0];
  }
  if (!run) return;
  run.bookmarks = ctx.pendingBookmarks;
  ctx.pendingBookmarks = undefined;
}

/** Associate an anchor with the next rendered run, including a later paragraph. */
export function parseLinkedRuns(
  xml: string,
  ctx: Context,
  segments: ParagraphSegment[],
  parseSlice: (slice: string, href?: string, tooltip?: string) => void,
) {
  const parse = (slice: string, href?: string, tooltip?: string) =>
    readRuns(ctx, segments, () => parseSlice(slice, href, tooltip));
  let cursor = 0;
  for (const node of matchBalancedTags(xml, ["w:hyperlink", "w:fldSimple", "w:bookmarkStart"])) {
    if (node.start > cursor) parse(xml.slice(cursor, node.start));
    cursor = node.end;
    if (node.tag === "w:bookmarkStart") {
      noteBookmark(ctx, node.attrs);
      continue;
    }
    const raw = readTarget(ctx, node.attrs);
    const tooltip = getXmlAttr(node.attrs, "w:tooltip")?.trim().slice(0, 1024) || undefined;
    parse(node.body, ctx.runBudget.internHyperlink(raw), tooltip);
  }
  if (cursor < xml.length) parse(xml.slice(cursor));
}

function readTarget(ctx: Context, attrs: string) {
  const instr = getXmlAttr(attrs, "w:instr");
  if (instr) return parseHyperlinkFieldInstr(instr.slice(0, ctx.runBudget.maxFieldInstrLength));
  const id = getXmlAttr(attrs, "r:id");
  const anchor = getXmlAttr(attrs, "w:anchor")?.replace(/^#/, "");
  if (!id) return anchor ? `#${anchor}` : undefined;
  const target = ctx.rels.get(id)?.target;
  return target && anchor ? `${target.split("#", 1)[0]}#${anchor}` : target;
}

export function resolveBookmarks(pages: DocxLayoutPage[]) {
  const targets = new Map<string, { index: number; rect: NormalizedRect }>();
  for (const page of pages) {
    for (const [name, rect] of page.bookmarks ?? [])
      if (!targets.has(name)) targets.set(name, { index: page.pageIndex, rect });
    delete page.bookmarks;
  }
  for (const page of pages)
    for (const link of page.links) {
      if (!link.uri?.startsWith("#")) continue;
      const target = targets.get(link.uri.slice(1));
      if (!target) continue;
      link.uri = null;
      link.destPageIndex = target.index;
      link.destRect = target.rect;
    }
}
