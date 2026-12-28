import type { OoxmlChart } from "../office-charts-omml.js";
import { pictureLinkBounds } from "../office-picture.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout-types.js";
import { isSafeExternalUrl } from "./docx-link-target.js";
import {
  extractChartFromRun,
  extractImageFromRun,
  extractShapeFromRun,
  extractVmlImageFromRun,
} from "./docx-notes.js";
import { textLineHeight } from "./docx-para/font-line-height.js";
import { rubyExtra } from "./docx-ruby.js";
import type { DocxRunBudget } from "./docx-run-limits.js";
import type { DocxBlock, DocxRelationship, DocxRun, DocxRunStyle } from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

interface Context {
  rels: Map<string, DocxRelationship>;
  warnings: string[];
  charts: Map<string, OoxmlChart>;
  runBudget: DocxRunBudget;
}

// Preserve drawing position even when text appears on both sides in a single run.
export function parseRunContent(
  body: string,
  ctx: Context,
  target: DocxBlock[],
  style: DocxRunStyle,
  hyperlink: string | undefined,
  current: () => DocxRun[],
  append: (xml: string) => void,
) {
  const objects = matchBalancedTags(body, ["w:drawing", "w:pict", "wps:wsp"]);
  if (!objects.length) {
    append(body);
    return;
  }
  let start = 0;
  for (const obj of objects) {
    if (obj.start > start) append(body.slice(start, obj.start));
    start = obj.end;
    // A group or a text box is read as a whole: a picture inside must not stand for all of it
    // (#3431, and the text of a box would be lost).
    const whole = /<wpg:wgp|<wps:txbx/.test(obj.full)
      ? extractShapeFromRun(obj.full, ctx.rels)
      : null;
    const drawing =
      whole ?? linkedImage(obj, ctx, hyperlink) ?? extractShapeFromRun(obj.full, ctx.rels);
    const chart = extractChartFromRun(obj.body, ctx.rels, ctx.charts);
    if (chart) target.push(chart);
    if (!drawing) continue;
    if (!isInline(obj.full, drawing)) target.push(drawing);
    else if (ctx.runBudget.tryConsumeRun())
      current().push({ text: "", style: { ...style, inline: drawing } });
  }
  if (start < body.length) append(body.slice(start));
}
/** A form control or an old picture without a position stands in its line of text (#3722). */
function isInline(xml: string, drawing: DocxBlock): boolean {
  if (xml.includes("<w:drawing") || xml.includes("<wp:")) return xml.includes("<wp:inline");
  return drawing.kind === "image" && /<v:shape\b/.test(xml) && !/position:\s*absolute/.test(xml);
}

export function inlineHeight(run: PositionedRun): number {
  const obj = run.style.inline;
  return obj ? (obj.heightPt * run.width) / obj.widthPt : 0;
}
export function lineTextOffset(line: LayoutLine) {
  const extra = rubyExtra(line.runs);
  if (!line.runs.some((run) => run.style.inline)) return extra;
  return Math.max(extra, line.height - textLineHeight(line.runs));
}
export function placeInline(page: DocxLayoutPage, line: LayoutLine, run: PositionedRun) {
  const obj = run.style.inline;
  if (!obj) return;
  const height = inlineHeight(run);
  const box = { x: line.x + run.x, y: line.y + line.height - height, width: run.width, height };
  if (obj.kind === "image") page.images.push({ ...obj, ...box });
  else page.shapes.push({ ...obj, ...box });
}
function linkedImage(obj: { body: string; full: string }, ctx: Context, hyperlink?: string) {
  const image =
    extractImageFromRun(obj.body, ctx.rels) ??
    extractVmlImageFromRun(obj.full, ctx.rels, ctx.warnings);
  if (image) {
    const click = matchTagBlocks(obj.body, "a:hlinkClick")[0];
    const id = click && getXmlAttr(click.header, "r:id");
    const href = id ? ctx.runBudget.internHyperlink(ctx.rels.get(id)?.target) : hyperlink;
    if (href) image.pictureStyle = { ...image.pictureStyle, href };
  }
  return image;
}

export function addPictureLinks(page: DocxLayoutPage) {
  for (const [i, image] of page.images.entries()) {
    const uri = image.pictureStyle?.href;
    if (!uri || !isSafeExternalUrl(uri)) continue;
    const { x, y, width, height } = pictureLinkBounds(image, image.pictureStyle?.rot);
    page.links.push({
      id: `docx-picture-${page.pageIndex}-${i}`,
      pageIndex: page.pageIndex,
      uri,
      destPageIndex: null,
      rect: {
        left: x / page.width,
        top: y / page.height,
        width: width / page.width,
        height: height / page.height,
      },
    });
  }
}
