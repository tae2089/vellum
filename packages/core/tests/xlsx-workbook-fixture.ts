import { parseXlsxArchive, type XlsxParsedWorkbook } from "../src/adapters/xlsx/xlsx-parser.js";

function createStoredZip(entries: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = typeof entry.data === "string" ? enc.encode(entry.data) : entry.data;
    const lfh = new Uint8Array(30 + nameBytes.length + body.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint32(18, body.length, true);
    lfhView.setUint32(22, body.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(body, 30 + nameBytes.length);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint32(20, body.length, true);
    cdView.setUint32(24, body.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export interface FixtureSheet {
  name: string;
  /** Rows of cell values, starting at A1. `null` leaves the cell out of the file. */
  rows?: Array<Array<number | string | null>>;
  /** Raw `<sheetData>` content, used instead of `rows`. */
  sheetData?: string;
  cols?: string;
  /** Raw XML placed after `</sheetData>`. */
  tail?: string;
  state?: string;
}

const NS =
  'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"';

const STYLES = `<styleSheet ${NS}><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs><dxfs><dxf><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf></dxfs></styleSheet>`;

function rowsXml(rows: NonNullable<FixtureSheet["rows"]>): string {
  return rows
    .map((row, r) => {
      const cells = row.map((v, c) => {
        if (v === null) return "";
        const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
        return typeof v === "number"
          ? `<c r="${ref}"><v>${v}</v></c>`
          : `<c r="${ref}" t="str"><v>${v}</v></c>`;
      });
      return `<row r="${r + 1}">${cells.join("")}</row>`;
    })
    .join("");
}

/** Builds the bytes of a minimal workbook. */
export function fixtureWorkbookBytes(
  sheets: FixtureSheet[],
  definedNames = "",
  parts: Array<{ name: string; data: string }> = [],
): Uint8Array {
  const tags = sheets.map(
    (s, i) =>
      `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"${s.state ? ` state="${s.state}"` : ""}/>`,
  );
  const rels = sheets.map(
    (_, i) => `<Relationship Id="rId${i + 1}" Type="ws" Target="worksheets/sheet${i + 1}.xml"/>`,
  );
  return createStoredZip([
    {
      name: "xl/workbook.xml",
      data: `<workbook ${NS}><sheets>${tags.join("")}</sheets><definedNames>${definedNames}</definedNames></workbook>`,
    },
    { name: "xl/_rels/workbook.xml.rels", data: `<Relationships>${rels.join("")}</Relationships>` },
    { name: "xl/styles.xml", data: STYLES },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: `<worksheet ${NS}>${s.cols ?? ""}<sheetData>${s.sheetData ?? rowsXml(s.rows ?? [])}</sheetData>${s.tail ?? ""}</worksheet>`,
    })),
    ...parts,
  ]);
}

/** Builds a minimal workbook and parses it through the real XLSX parser. */
export function parseFixtureWorkbook(
  sheets: FixtureSheet[],
  definedNames = "",
  parts: Array<{ name: string; data: string }> = [],
): Promise<XlsxParsedWorkbook> {
  return parseXlsxArchive(fixtureWorkbookBytes(sheets, definedNames, parts), "fixture.xlsx");
}

export interface PaintOp {
  op: "rect" | "moveTo" | "lineTo" | "arc" | "stroke" | "strokeRect" | "text" | "clip";
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  lineWidth: number;
}

/** Canvas 2D stand-in that records painted geometry together with the active colour. */
export function recordingContext(): { ctx: CanvasRenderingContext2D; ops: PaintOp[] } {
  const ops: PaintOp[] = [];
  const state = { fillStyle: "" as unknown, strokeStyle: "" as unknown, lineWidth: 1 };
  const add = (op: PaintOp["op"], x = 0, y = 0, w = 0, h = 0, stroke = false) => {
    const paint = stroke ? state.strokeStyle : state.fillStyle;
    const color =
      typeof paint === "string" ? paint : `gradient:${(paint as Stops).stops.join(",")}`;
    ops.push({ op, x, y, w, h, color, lineWidth: state.lineWidth });
  };
  type Stops = { stops: string[] };
  const target: Record<string, unknown> = {
    fillRect: (x: number, y: number, w: number, h: number) => add("rect", x, y, w, h),
    strokeRect: (x: number, y: number, w: number, h: number) => add("strokeRect", x, y, w, h, true),
    moveTo: (x: number, y: number) => add("moveTo", x, y, 0, 0, true),
    lineTo: (x: number, y: number) => add("lineTo", x, y, 0, 0, true),
    arc: (x: number, y: number, r: number) => add("arc", x, y, r, r),
    stroke: () => add("stroke", 0, 0, 0, 0, true),
    clip: () => add("clip"),
    fillText: (_text: string, x: number, y: number) => add("text", x, y),
    measureText: (text: string) => ({ width: text.length * 6 }),
    createLinearGradient: () => {
      const stops: string[] = [];
      return { stops, addColorStop: (_at: number, color: string) => stops.push(color) };
    },
  };
  const ctx = new Proxy(target, {
    get: (t, key) => (key in t ? t[key as string] : key in state ? state[key as never] : () => {}),
    set: (_t, key, value) => {
      (state as Record<string, unknown>)[key as string] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface VisibleOp {
  kind: "text" | "fill" | "line";
  text: string;
  color: string;
  x: number;
  y: number;
}

/**
 * Canvas stand-in that keeps only what ends up visible, in canvas pixels. It follows
 * translate, scale, right-angle rotation and rectangular clips.
 */
export function visibleCanvas(): { canvas: HTMLCanvasElement; seen: VisibleOp[] } {
  const seen: VisibleOp[] = [];
  const everything: Box = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 };
  let now = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, clip: everything };
  const stack: Array<typeof now> = [];
  let path: Array<[number, number]> = [];
  const style: Record<string, unknown> = { fillStyle: "", strokeStyle: "" };
  const at = (x: number, y: number): [number, number] => [
    now.a * x + now.c * y + now.e,
    now.b * x + now.d * y + now.f,
  ];
  const box = (points: Array<[number, number]>): Box => ({
    left: Math.min(...points.map((p) => p[0])),
    right: Math.max(...points.map((p) => p[0])),
    top: Math.min(...points.map((p) => p[1])),
    bottom: Math.max(...points.map((p) => p[1])),
  });
  const see = (kind: VisibleOp["kind"], [x, y]: [number, number], color: unknown, text = "") => {
    const { left, right, top, bottom } = now.clip;
    if (x < left || x > right || y < top || y > bottom) return;
    seen.push({ kind, text, color: String(color), x, y });
  };
  const addRect = (x: number, y: number, w: number, h: number) =>
    path.push(at(x, y), at(x + w, y + h));
  const seeLine = () => {
    const b = box(path);
    see("line", [(b.left + b.right) / 2, (b.top + b.bottom) / 2], style.strokeStyle);
  };
  const target: Record<string, unknown> = {
    save: () => stack.push({ ...now }),
    restore: () => {
      now = stack.pop() ?? now;
    },
    translate: (x: number, y: number) => {
      [now.e, now.f] = at(x, y);
    },
    scale: (x: number, y: number) => {
      now = { ...now, a: now.a * x, b: now.b * x, c: now.c * y, d: now.d * y };
    },
    rotate: (r: number) => {
      const [cos, sin] = [Math.round(Math.cos(r)), Math.round(Math.sin(r))];
      const { a, b, c, d } = now;
      now = {
        ...now,
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: c * cos - a * sin,
        d: d * cos - b * sin,
      };
    },
    beginPath: () => {
      path = [];
    },
    rect: addRect,
    moveTo: (x: number, y: number) => path.push(at(x, y)),
    lineTo: (x: number, y: number) => path.push(at(x, y)),
    stroke: () => path.length && seeLine(),
    clip: () => {
      const b = box(path);
      now.clip = {
        left: Math.max(now.clip.left, b.left),
        right: Math.min(now.clip.right, b.right),
        top: Math.max(now.clip.top, b.top),
        bottom: Math.min(now.clip.bottom, b.bottom),
      };
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      path = [];
      addRect(x, y, w, h);
      seeLine();
    },
    fillRect: (x: number, y: number, w: number, h: number) =>
      see("fill", at(x + w / 2, y + h / 2), style.fillStyle),
    fillText: (text: string, x: number, y: number) => see("text", at(x, y), style.fillStyle, text),
    measureText: (text: string) => ({ width: text.length * 6 }),
  };
  const ctx = new Proxy(target, {
    get: (t, key) => (key in t ? t[key as string] : key in style ? style[key as string] : () => {}),
    set: (_t, key, value) => {
      style[key as string] = value;
      return true;
    },
  });
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx };
  return { canvas: canvas as unknown as HTMLCanvasElement, seen };
}
