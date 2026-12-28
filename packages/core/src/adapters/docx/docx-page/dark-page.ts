import type { DocxLayoutPage, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { contrastPage, contrastParagraph, contrastRuns } from "../docx-table/auto-contrast.js";
import { DEFAULT_RUN_STYLE } from "../docx-types.js";
import type { TextboxContent } from "./textbox.js";

/** The colour of note text that states none. */
const NOTE_COLOR = "#475569";

/** The colour Word's "automatic" text takes on `background`, if it is not the usual one. */
function lightInk(background: string | undefined): string | undefined {
  const [probe] = contrastRuns([{ text: "", style: DEFAULT_RUN_STYLE }], background);
  const color = probe?.style.color;
  return color === DEFAULT_RUN_STYLE.color ? undefined : color;
}

type Area = { x: number; y: number; width: number; height: number };

const holds = (area: Area, x: number, y: number) =>
  x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;

/**
 * What lies behind the middle of a box without a fill: a filled shape painted before it, else
 * the page. A picture or a gradient has no one colour, so it gives none.
 */
function behind(page: DocxLayoutPage, shape: LayoutShape, background: string): string | undefined {
  const x = shape.x + shape.width / 2;
  const y = shape.y + shape.height / 2;
  const at = page.shapes.indexOf(shape);
  // Shapes behind the text are painted first; within a layer, in their order.
  const before = (other: LayoutShape, i: number) =>
    Boolean(other.behind) === Boolean(shape.behind) ? i < at : Boolean(other.behind);
  const under = page.shapes
    .filter((other, i) => before(other, i) && (other.fill || other.gradient) && holds(other, x, y))
    .at(-1);
  if (under) return under.gradient ? undefined : under.fill;
  return page.images.some((image) => holds(image, x, y)) ? undefined : background;
}

/** The text of a box on a dark page, light where nothing light lies behind it (#3442). */
export function contrastTextbox(
  page: DocxLayoutPage,
  shape: LayoutShape,
  textbox: TextboxContent,
  pageBackground: string | undefined,
): TextboxContent {
  if (!pageBackground || !lightInk(pageBackground) || shape.gradient) return textbox;
  const background = shape.fill ?? behind(page, shape, pageBackground);
  if (!lightInk(background)) return textbox;
  // The tables are this box's own: they are recoloured in place, once.
  contrastPage(textbox.tables ?? [], background);
  return {
    ...textbox,
    paragraphs: textbox.paragraphs.map((p) => (p.shading ? p : contrastParagraph(p, background))),
  };
}

/** Footnotes and endnotes lie straight on the page: light on a dark one (#3442). */
export function contrastNotes(
  pages: DocxLayoutPage[],
  body: ReadonlySet<LayoutLine>,
  pageBackground: string | undefined,
): void {
  const color = lightInk(pageBackground);
  if (!color) return;
  for (const line of pages.flatMap((page) => page.lines)) {
    if (body.has(line)) continue;
    for (const run of line.runs)
      if (run.style.color === NOTE_COLOR) run.style = { ...run.style, color };
  }
}
