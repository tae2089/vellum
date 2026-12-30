import {
  DEFAULT_RUN_STYLE,
  type DocxBlock,
  type DocxParagraph,
  type DocxRun,
  type DocxRunStyle,
} from "../docx-types.js";

const LIGHT_TEXT = "#ffffff";

export function isDark(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  return ((r ?? 255) * 0.299 + (g ?? 255) * 0.587 + (b ?? 255) * 0.114) / 255 < 0.4;
}

/**
 * Word draws "automatic" text white on a dark fill (#2570). Runs keep the default
 * colour until here, so a colour the author chose is never changed. The run's own
 * highlight or shading is what lies behind it; otherwise `background` does.
 */
export function contrastRuns(runs: DocxRun[], background: string | undefined): DocxRun[] {
  return runs.map((run) => {
    const behind = run.style.highlight ?? run.style.shading ?? background;
    const { color, colorSource } = run.style;
    const automatic = (!colorSource || colorSource === "auto") && color === DEFAULT_RUN_STYLE.color;
    if (!automatic || !behind || !isDark(behind)) return run;
    return { ...run, style: { ...run.style, color: LIGHT_TEXT } };
  });
}

/** How a number without run properties is drawn: plain, at the size of its text. */
function plainMarker(runs: DocxRun[]): DocxRunStyle {
  const fontSize = runs[0]?.style.fontSize ?? DEFAULT_RUN_STYLE.fontSize;
  return { ...DEFAULT_RUN_STYLE, fontFamily: "sans-serif", fontSize };
}

type Listed = Pick<DocxParagraph, "runs" | "listMarker" | "listMarkerStyle">;

/** The runs and the list number of one paragraph on `background` (#3442). */
export function contrastParagraph<T extends Listed>(
  paragraph: T,
  background: string | undefined,
): T {
  const { listMarker, listMarkerStyle, runs } = paragraph;
  const style = listMarkerStyle ?? (listMarker ? plainMarker(runs) : undefined);
  const [marker] = style ? contrastRuns([{ text: "", style }], background) : [];
  return {
    ...paragraph,
    runs: contrastRuns(runs, background),
    ...(marker && marker.style !== style ? { listMarkerStyle: marker.style } : {}),
  };
}

/** Marks what the page, and nothing nearer, made light: a drawing behind may undo it. */
function pageLit(before: DocxParagraph, after: DocxParagraph): DocxParagraph {
  const mark = (style: DocxRunStyle): DocxRunStyle => ({ ...style, pageLit: true });
  const marker = after.listMarkerStyle;
  return {
    ...after,
    runs: after.runs.map((run, i) =>
      run === before.runs[i] ? run : { ...run, style: mark(run.style) },
    ),
    ...(marker && marker !== before.listMarkerStyle ? { listMarkerStyle: mark(marker) } : {}),
  };
}

/**
 * Text that lies straight on a dark page is light too (#3442). A paragraph or cell
 * with a fill of its own hides the page, and was settled when it was parsed.
 */
export function contrastPage(blocks: readonly DocxBlock[], background: string | undefined): void {
  for (const block of blocks) {
    if (block.kind === "paragraph" && !block.shading)
      Object.assign(block, pageLit(block, contrastParagraph(block, background)));
    if (block.kind !== "table") continue;
    for (const cell of block.rows.flat()) {
      if (cell.shading) continue;
      contrastPage(cell.paragraphs, background);
      contrastPage(
        (cell.nestedTables ?? []).map((nested) => nested.table),
        background,
      );
    }
  }
}
