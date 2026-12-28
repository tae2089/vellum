import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { tonePptxColor } from "./pptx-color-utils.js";
import type { PptxCustomGeom, PptxCustomPath, PptxPathCommand, PptxTextBox } from "./pptx-types.js";

const PATH_CMD_TAGS = [
  "a:moveTo",
  "a:lnTo",
  "a:cubicBezTo",
  "a:quadBezTo",
  "a:arcTo",
  "a:close",
] as const;

function parseCoord(raw: string | null, guides: ReadonlyMap<string, number>): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number.parseFloat(trimmed);
  return guides.get(trimmed) ?? null;
}

function parseGuides(custBody: string): Map<string, number> {
  const guides = new Map<string, number>();
  const gdLst = matchTagBlocks(custBody, "a:gdLst")[0];
  if (!gdLst) return guides;
  for (const gd of matchTagBlocks(gdLst.body, "a:gd")) {
    const name = getXmlAttr(gd.header, "name");
    const fmla = getXmlAttr(gd.header, "fmla");
    if (!name || !fmla) continue;
    const valMatch = /^val\s+(-?\d+(?:\.\d+)?)$/.exec(fmla.trim());
    if (valMatch?.[1]) guides.set(name, Number.parseFloat(valMatch[1]));
  }
  return guides;
}

function parsePoints(body: string, guides: ReadonlyMap<string, number>): [number, number][] | null {
  const pts: [number, number][] = [];
  for (const pt of matchTagBlocks(body, "a:pt")) {
    const x = parseCoord(getXmlAttr(pt.header, "x"), guides);
    const y = parseCoord(getXmlAttr(pt.header, "y"), guides);
    if (x === null || y === null) return null;
    pts.push([x, y]);
  }
  return pts;
}

function parsePathCommand(
  tag: string,
  header: string,
  body: string,
  guides: ReadonlyMap<string, number>,
): PptxPathCommand | null {
  if (tag === "a:close") return { cmd: "close" };
  if (tag === "a:arcTo") {
    const wR = parseCoord(getXmlAttr(header, "wR"), guides);
    const hR = parseCoord(getXmlAttr(header, "hR"), guides);
    const stAngRaw = parseCoord(getXmlAttr(header, "stAng"), guides);
    const swAngRaw = parseCoord(getXmlAttr(header, "swAng"), guides);
    if (wR === null || hR === null || stAngRaw === null || swAngRaw === null) return null;
    return { cmd: "arcTo", wR, hR, stAng: stAngRaw / 60000, swAng: swAngRaw / 60000 };
  }
  const pts = parsePoints(body, guides);
  if (!pts) return null;
  if (tag === "a:moveTo" && pts[0]) return { cmd: "moveTo", x: pts[0][0], y: pts[0][1] };
  if (tag === "a:lnTo" && pts[0]) return { cmd: "lnTo", x: pts[0][0], y: pts[0][1] };
  if (tag === "a:quadBezTo" && pts[0] && pts[1]) {
    return { cmd: "quadBezTo", x1: pts[0][0], y1: pts[0][1], x: pts[1][0], y: pts[1][1] };
  }
  if (tag === "a:cubicBezTo" && pts[0] && pts[1] && pts[2]) {
    return {
      cmd: "cubicBezTo",
      x1: pts[0][0],
      y1: pts[0][1],
      x2: pts[1][0],
      y2: pts[1][1],
      x: pts[2][0],
      y: pts[2][1],
    };
  }
  return null;
}

function parseOptionalDim(header: string, attr: string): number | undefined {
  const raw = getXmlAttr(header, attr);
  const n = raw !== null ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const KNOWN_PATH_TAGS = new Set<string>([...PATH_CMD_TAGS, "a:pt"]);

function hasUnknownPathTag(pathBody: string): boolean {
  const re = /<(a:[A-Za-z0-9]+)\b/g;
  let m = re.exec(pathBody);
  while (m !== null) {
    if (m[1] && !KNOWN_PATH_TAGS.has(m[1])) return true;
    m = re.exec(pathBody);
  }
  return false;
}

function parseSingleCustomPath(
  header: string,
  body: string,
  guides: ReadonlyMap<string, number>,
): PptxCustomPath | null {
  if (hasUnknownPathTag(body)) return null;
  const commands: PptxPathCommand[] = [];
  for (const tok of matchBalancedTags(body, PATH_CMD_TAGS)) {
    const cmd = parsePathCommand(tok.tag, tok.attrs, tok.body, guides);
    if (!cmd) return null;
    commands.push(cmd);
  }
  if (commands.length === 0) return null;
  const w = parseOptionalDim(header, "w");
  const h = parseOptionalDim(header, "h");
  const fill = getXmlAttr(header, "fill") ?? undefined;
  const strokeAttr = getXmlAttr(header, "stroke");
  return {
    ...(w !== undefined ? { w } : {}),
    ...(h !== undefined ? { h } : {}),
    ...(fill ? { fill } : {}),
    ...(strokeAttr === "0" || strokeAttr === "false" ? { stroke: false } : {}),
    commands,
  };
}

/** Parses DrawingML `<a:custGeom>` `<a:pathLst>` commands (#1669). */
export function parseCustomGeom(spPrBody: string): PptxCustomGeom | undefined {
  const cust = matchTagBlocks(spPrBody, "a:custGeom")[0];
  if (!cust) return undefined;
  const guides = parseGuides(cust.body);
  const pathLst = matchTagBlocks(cust.body, "a:pathLst")[0];
  if (!pathLst) {
    return {
      paths: [],
      invalid: true,
      warning: "Custom geometry (a:custGeom) is missing a:pathLst; skipped fallback fill.",
    };
  }
  const paths: PptxCustomPath[] = [];
  for (const pathBlock of matchTagBlocks(pathLst.body, "a:path")) {
    const parsed = parseSingleCustomPath(pathBlock.header, pathBlock.body, guides);
    if (!parsed) {
      return {
        paths: [],
        invalid: true,
        warning:
          "Custom geometry (a:custGeom) contains unsupported or unparseable path commands; skipped fallback fill.",
      };
    }
    paths.push(parsed);
  }
  if (paths.length === 0) {
    return {
      paths: [],
      invalid: true,
      warning:
        "Custom geometry (a:custGeom) contains unsupported or unparseable path commands; skipped fallback fill.",
    };
  }
  return { paths };
}

function traceArcTo(
  ctx: CanvasRenderingContext2D,
  curX: number,
  curY: number,
  wR: number,
  hR: number,
  stAngDeg: number,
  swAngDeg: number,
): [number, number] {
  const rx = Math.abs(wR);
  const ry = Math.abs(hR);
  if (rx < 1e-4 || ry < 1e-4) return [curX, curY];
  const stPolar = (stAngDeg * Math.PI) / 180;
  const swPolar = (swAngDeg * Math.PI) / 180;
  const endPolar = stPolar + swPolar;
  const stT = Math.atan2(rx * Math.sin(stPolar), ry * Math.cos(stPolar));
  const endT = Math.atan2(rx * Math.sin(endPolar), ry * Math.cos(endPolar));
  const cx = curX - rx * Math.cos(stT);
  const cy = curY - ry * Math.sin(stT);
  if (typeof ctx.ellipse === "function") {
    ctx.ellipse(cx, cy, rx, ry, 0, stT, endT, swPolar < 0);
  } else {
    ctx.lineTo(cx + rx * Math.cos(endT), cy + ry * Math.sin(endT));
  }
  return [cx + rx * Math.cos(endT), cy + ry * Math.sin(endT)];
}

/** Traces a single `PptxCustomPath` scaled to `(x, y, width, height)` onto `ctx`. */
const pathTones = new Map([
  ["darken", -0.4],
  ["darkenLess", -0.2],
  ["lighten", 0.4],
  ["lightenLess", 0.2],
]);

/** Derive only the current path's paint, leaving sibling paths and the outline unchanged. */
export function applyPptxPathFill(box: PptxTextBox, fill?: string): PptxTextBox {
  const amount = fill ? pathTones.get(fill) : undefined;
  if (amount === undefined) return box;
  const tone = (color: string) => tonePptxColor(color, amount);
  const { fillColor, fillGradient, fillPattern } = box;
  return {
    ...box,
    ...(box.fillImagePath ? { fillImageTone: amount } : {}),
    ...(fillColor ? { fillColor: tone(fillColor) } : {}),
    ...(fillGradient
      ? {
          fillGradient: {
            ...fillGradient,
            stops: fillGradient.stops.map((stop) => ({ ...stop, color: tone(stop.color) })),
          },
        }
      : {}),
    ...(fillPattern
      ? {
          fillPattern: {
            ...fillPattern,
            bgColor: tone(fillPattern.bgColor),
            fgColor: tone(fillPattern.fgColor),
          },
        }
      : {}),
  };
}

export function traceCustomPath(
  ctx: CanvasRenderingContext2D,
  path: PptxCustomPath,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const sx = path.w && path.w > 0 ? width / path.w : 1 / 12700;
  const sy = path.h && path.h > 0 ? height / path.h : 1 / 12700;
  let curX = x;
  let curY = y;
  let startX = x;
  let startY = y;
  ctx.beginPath();
  for (const cmd of path.commands) {
    if (cmd.cmd === "moveTo") {
      curX = x + cmd.x * sx;
      curY = y + cmd.y * sy;
      startX = curX;
      startY = curY;
      ctx.moveTo(curX, curY);
    } else if (cmd.cmd === "lnTo") {
      curX = x + cmd.x * sx;
      curY = y + cmd.y * sy;
      ctx.lineTo(curX, curY);
    } else if (cmd.cmd === "cubicBezTo") {
      curX = x + cmd.x * sx;
      curY = y + cmd.y * sy;
      ctx.bezierCurveTo(
        x + cmd.x1 * sx,
        y + cmd.y1 * sy,
        x + cmd.x2 * sx,
        y + cmd.y2 * sy,
        curX,
        curY,
      );
    } else if (cmd.cmd === "quadBezTo") {
      curX = x + cmd.x * sx;
      curY = y + cmd.y * sy;
      ctx.quadraticCurveTo(x + cmd.x1 * sx, y + cmd.y1 * sy, curX, curY);
    } else if (cmd.cmd === "arcTo") {
      [curX, curY] = traceArcTo(ctx, curX, curY, cmd.wR * sx, cmd.hR * sy, cmd.stAng, cmd.swAng);
    } else if (cmd.cmd === "close") {
      ctx.closePath();
      curX = startX;
      curY = startY;
    }
  }
}
