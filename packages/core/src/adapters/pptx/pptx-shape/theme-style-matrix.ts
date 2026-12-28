import { matchTagBlocks } from "../../docx/docx-xml.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { PptxThemeColors } from "../pptx-theme.js";

const fillTags = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const lists = {
  fill: ["a:fillStyleLst", fillTags],
  background: ["a:bgFillStyleLst", fillTags],
  line: ["a:lnStyleLst", ["a:ln"]],
  effect: ["a:effectStyleLst", ["a:effectStyle"]],
} as const;

type Kind = keyof typeof lists;
interface ThemeFormat {
  entries: ReadonlyMap<Kind, readonly string[]>;
  rels: ReadonlyMap<string, string> | undefined;
}
const formats = new WeakMap<PptxThemeColors, ThemeFormat>();

export function registerThemeStyleMatrix(
  theme: PptxThemeColors,
  xml: string,
  rels?: ReadonlyMap<string, string>,
): void {
  const matrix = matchTagBlocks(xml, "a:fmtScheme")[0];
  if (!matrix) return;
  const entries = new Map<Kind, readonly string[]>();
  for (const kind of Object.keys(lists) as Kind[]) {
    const [tag, members] = lists[kind];
    const list = matchTagBlocks(matrix.body, tag)[0];
    if (list)
      entries.set(
        kind,
        matchBalancedTags(list.body, members).map((node) => node.full),
      );
  }
  formats.set(theme, { entries, rels });
}

export function copyThemeStyleMatrix(source: PptxThemeColors, target: PptxThemeColors): void {
  const entries = formats.get(source);
  if (entries) formats.set(target, entries);
}

/** Format lists are one-based; the background list starts at 1001. */
export function readThemeStyle(
  theme: PptxThemeColors,
  kind: Kind,
  idx: number,
): string | undefined {
  if (!Number.isInteger(idx)) return undefined;
  const offset = kind === "background" ? 1001 : 1;
  if (idx < offset) return undefined;
  return formats.get(theme)?.entries.get(kind)?.[idx - offset];
}

export function readThemeStyleRelationships(
  theme: PptxThemeColors,
): ReadonlyMap<string, string> | undefined {
  return formats.get(theme)?.rels;
}

export function themeWithPlaceholder(
  theme: PptxThemeColors,
  color: string | null,
): PptxThemeColors {
  if (!color) return theme;
  return new Map(theme).set("phclr", color);
}
