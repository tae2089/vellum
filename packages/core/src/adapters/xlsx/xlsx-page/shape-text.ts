import { graphemes } from "../../../graphemes.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { type ShapePictureBullet, shapeBulletReader } from "./shape-bullets.js";

export interface ShapeTextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  color?: string;
  fontSize: number;
  pictureBullet?: ShapePictureBullet;
}

export interface ShapeTextParagraph {
  runs: ShapeTextRun[];
  align?: string;
  pictureBullet?: ShapePictureBullet;
}

export interface ShapeTextBox {
  paragraphs: ShapeTextParagraph[];
  insets: { left: number; right: number; top: number; bottom: number };
  anchor?: string;
  wrap: boolean;
  vertical: boolean;
}

type Bounds = { x: number; y: number; width: number; height: number };
type Measure = (text: string, size: number, bold: boolean, italic: boolean) => number;
type Fragment = ShapeTextRun & { width: number; offset: number };
type TextLine = { fragments: Fragment[]; width: number; height: number; align?: string };

const normalRun = (text: string): ShapeTextRun => ({
  text,
  bold: false,
  italic: false,
  fontSize: 12,
});

function parseParagraph(
  para: string,
  readRun: (body: string) => ShapeTextRun,
  readBullet: ReturnType<typeof shapeBulletReader>,
): ShapeTextParagraph {
  const props = matchTagBlocks(para, "a:pPr")[0];
  const first = matchTagBlocks(para, "a:r").map((block) => ({ ...block, lineBreak: false }));
  const breaks = matchTagBlocks(para, "a:br").map((block) => ({ ...block, lineBreak: true }));
  const runs = [...first, ...breaks]
    .sort((a, b) => a.start - b.start)
    .map((block) => (block.lineBreak ? normalRun("\n") : readRun(block.body)));
  if (runs.length === 0) runs.push(readRun(para));
  const bullet = matchTagBlocks(props?.body ?? "", "a:buChar")[0];
  const char = bullet && getXmlAttr(bullet.header, "char");
  const { number, picture } = readBullet(props);
  const marker = char ? decodeXmlEntities(char) : number;
  if (marker) runs.unshift({ ...(runs[0] ?? normalRun("")), text: `${marker} ` });
  return {
    runs,
    align: props ? (getXmlAttr(props.header, "algn") ?? undefined) : undefined,
    pictureBullet: picture,
  };
}

export function readShapeTextBox(
  body: string,
  readRun: (body: string) => ShapeTextRun,
  resolvePicture?: (id: string) => string | undefined,
): ShapeTextBox {
  const properties = matchTagBlocks(body, "a:bodyPr")[0]?.header ?? "";
  const paras = matchTagBlocks(body, "a:p");
  const inset = (attr: string, fallback: number) => {
    const raw = getXmlAttr(properties, attr);
    const px = raw === null ? NaN : Number(raw) / 9525;
    return Number.isFinite(px) ? Math.max(0, px) : fallback;
  };
  const readBullet = shapeBulletReader(resolvePicture);
  return {
    paragraphs: (paras.length ? paras : [{ body }]).map((p) =>
      parseParagraph(p.body, readRun, readBullet),
    ),
    insets: {
      left: inset("lIns", 9.6),
      right: inset("rIns", 9.6),
      top: inset("tIns", 4.8),
      bottom: inset("bIns", 4.8),
    },
    anchor: getXmlAttr(properties, "anchor") ?? undefined,
    wrap: getXmlAttr(properties, "wrap") !== "none",
    vertical: getXmlAttr(properties, "vert") === "eaVert",
  };
}

function freshLine(align?: string): TextLine {
  return { fragments: [], width: 0, height: 16, align };
}

function glyphWidth(run: ShapeTextRun, text: string, measure: Measure): number {
  return measure(text, run.fontSize, run.bold, run.italic);
}

function mergeLineFragments(line: TextLine): void {
  const merged: Fragment[] = [];
  for (const piece of line.fragments) {
    const last = merged.at(-1);
    if (
      last &&
      !last.pictureBullet &&
      !piece.pictureBullet &&
      last.offset + last.text.length === piece.offset &&
      last.fontSize === piece.fontSize &&
      last.bold === piece.bold &&
      last.italic === piece.italic &&
      last.color === piece.color
    ) {
      last.text += piece.text;
      last.width += piece.width;
    } else merged.push(piece);
  }
  line.fragments = merged;
}

interface LineWriter {
  add(run: ShapeTextRun, text: string, size: number): void;
  flush(): void;
  fullWith(width: number): boolean;
  empty(): boolean;
  skip(chars: number): void;
}

function writeWord(
  run: ShapeTextRun,
  word: string,
  width: number,
  measure: Measure,
  out: LineWriter,
): void {
  const w = glyphWidth(run, word, measure);
  if (out.fullWith(w)) out.flush();
  if (w <= width) {
    out.add(run, word, w);
    return;
  }
  for (const ch of graphemes(word)) {
    const cw = glyphWidth(run, ch, measure);
    if (out.fullWith(cw)) out.flush();
    out.add(run, ch, cw);
  }
}

function writeHorizontalRun(
  run: ShapeTextRun,
  width: number,
  measure: Measure,
  out: LineWriter,
): void {
  for (const [text] of run.text.matchAll(/\n|[^\S\n]+|\S+/g)) {
    if (text === "\n") {
      out.flush();
      out.skip(1);
    } else if (text.trim() && Number.isFinite(width)) writeWord(run, text, width, measure, out);
    else if (out.empty() && Number.isFinite(width)) out.skip(text.length);
    else out.add(run, text, glyphWidth(run, text, measure));
  }
}

function pictureMarker(para: ShapeTextParagraph): ShapeTextRun | undefined {
  if (!para.pictureBullet) return undefined;
  const first = para.runs.find((run) => run.text && run.text !== "\n") ?? normalRun("");
  return {
    ...first,
    text: "",
    fontSize: first.fontSize * para.pictureBullet.scale,
    pictureBullet: para.pictureBullet,
  };
}

function horizontalLines(
  paragraphs: ShapeTextParagraph[],
  width: number,
  wrap: boolean,
  measure: Measure,
): TextLine[] {
  const lines: TextLine[] = [];
  let offset = 0;
  for (const para of paragraphs) {
    let line = freshLine(para.align);
    const flush = () => {
      let last = line.fragments.at(-1);
      while (last && !last.pictureBullet && !last.text.trim()) {
        line.width -= line.fragments.pop()?.width ?? 0;
        last = line.fragments.at(-1);
      }
      mergeLineFragments(line);
      lines.push(line);
      line = freshLine(para.align);
    };
    const add = (run: ShapeTextRun, text: string, size: number) => {
      line.fragments.push({ ...run, text, width: size, offset });
      line.width += size;
      line.height = Math.max(line.height, (run.fontSize * 4) / 3);
      offset += text.length;
    };
    const out: LineWriter = {
      add,
      flush,
      fullWith: (size) => line.fragments.length > 0 && line.width + size > width,
      empty: () => line.fragments.length === 0,
      skip: (chars) => {
        offset += chars;
      },
    };
    const marker = pictureMarker(para);
    if (marker) add(marker, "", marker.fontSize * 1.25);
    for (const run of para.runs) writeHorizontalRun(run, wrap ? width : Infinity, measure, out);
    flush();
    offset++;
  }
  return lines;
}

function firstVerticalColumn(para: ShapeTextParagraph, offset: number): TextLine {
  const column = freshLine(para.align);
  const marker = pictureMarker(para);
  if (marker) {
    column.fragments.push({ ...marker, width: marker.fontSize, offset });
    column.width += (marker.fontSize * 4) / 3;
    column.height = Math.max(column.height, marker.fontSize);
  }
  return column;
}

function verticalColumns(
  paragraphs: ShapeTextParagraph[],
  height: number,
  wrap: boolean,
  measure: Measure,
): TextLine[] {
  const columns: TextLine[] = [];
  let offset = 0;
  for (const para of paragraphs) {
    let column = firstVerticalColumn(para, offset);
    const flush = () => {
      columns.push(column);
      column = freshLine(para.align);
    };
    for (const run of para.runs) {
      for (const ch of graphemes(run.text)) {
        const lineAdvance = (run.fontSize * 4) / 3;
        if (ch === "\n") flush();
        else {
          if (wrap && column.width + lineAdvance > height && column.fragments.length) flush();
          const width = glyphWidth(run, ch, measure);
          column.fragments.push({ ...run, text: ch, width, offset });
          column.width += lineAdvance;
          column.height = Math.max(column.height, width, run.fontSize);
        }
        offset += ch.length;
      }
    }
    flush();
    offset++;
  }
  return columns;
}

function alignOffset(free: number, align?: string): number {
  if (align === "ctr") return Math.max(0, free / 2);
  if (align === "r" || align === "b") return Math.max(0, free);
  return 0;
}

export function positionShapeText(box: ShapeTextBox, b: Bounds, measure: Measure) {
  const { left, right, top, bottom } = box.insets;
  // Extra-small boxes should not consume their entire extent with the default insets.
  const x0 = b.x + Math.min(left, b.width / 4),
    y0 = b.y + Math.min(top, b.height / 4);
  const w = b.width - (x0 - b.x) - Math.min(right, b.width / 4);
  const h = b.height - (y0 - b.y) - Math.min(bottom, b.height / 4);
  const lines = box.vertical
    ? verticalColumns(box.paragraphs, h, box.wrap, measure)
    : horizontalLines(box.paragraphs, w, box.wrap, measure);
  const blockSize = lines.reduce((sum, line) => sum + line.height, 0);
  let cross = alignOffset((box.vertical ? w : h) - blockSize, box.anchor);
  return lines.flatMap((line) => {
    let along = alignOffset((box.vertical ? h : w) - line.width, line.align);
    const positioned = line.fragments.map((piece) => {
      const height = box.vertical ? (piece.fontSize * 4) / 3 : line.height;
      const x = box.vertical ? x0 + w - cross - line.height / 2 : x0 + along + piece.width / 2;
      const y = box.vertical ? y0 + along + height / 2 : y0 + cross + height / 2;
      along += box.vertical ? height : piece.width;
      return { ...piece, x, y, height };
    });
    cross += line.height;
    return positioned;
  });
}
