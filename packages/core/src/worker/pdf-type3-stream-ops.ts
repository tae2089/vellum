import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  extractGlyphCodes,
  type FontMetrics,
  formatTjArray,
  measureGlyphInPageSpace,
  type ResolvedResources,
  resolveEffectiveResources,
} from "./pdf-type3-font-metrics.js";
import {
  decodeContentStreamBytes,
  decodePdfName,
  type StreamToken,
} from "./pdf-type3-stream-tokenizer.js";
import type { PdfBox } from "./pdfium-redaction.js";
import {
  boxesIntersect,
  IDENTITY_MATRIX,
  type Matrix6,
  multiplyMatrices,
  transformPdfBox,
} from "./pdfium-redaction-geometry.js";

const STROKE_OPS = new Set(["S", "s", "B", "B*", "b", "b*"]);

export interface StreamRewriteContext {
  objMap: Map<number, string>;
  rawObjMap: Map<number, Uint8Array>;
  allocObjNum: () => number;
  boxes: readonly PdfBox[];
  redactedTokens: readonly string[];
  fontCache: Map<number, FontMetrics | null>;
  touchedFonts: Set<number>;
  removedCount: number;
  droppedTextCount: number;
  droppedInFormCount: number;
  modified: boolean;
}

export interface GraphicsState {
  ctm: Matrix6;
  lineWidth: number;
  clipBox: PdfBox | null;
  fontName: string;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  leading: number;
  rise: number;
}

export interface SubPathBuf {
  ops: string[];
  pts: Array<[number, number]>;
  hasBezier: boolean;
  segCount: number;
}

export interface McFrame {
  outIndex: number;
  propsRaw: string | null;
  propsName: string | null;
  touched: boolean;
}

export interface RewriteStreamResult {
  bytes: Uint8Array;
  extraXObjects: Map<string, number>;
  extraProperties: Map<string, number>;
  changed: boolean;
}

export function formatNum(n: number): string {
  return Number(n.toFixed(4)).toString();
}

export function processTextArray(
  items: readonly StreamToken[],
  font: FontMetrics,
  gs: GraphicsState,
  tm: Matrix6,
  boxes: readonly PdfBox[],
): { out: string; nextTm: Matrix6; dropped: number } {
  let curTm = tm;
  let dropped = 0;
  const outItems: Array<{ kind: "codes"; codes: number[] } | { kind: "adj"; value: number }> = [];
  const pushAdj = (val: number) => {
    const prev = outItems.at(-1);
    if (prev?.kind === "adj") prev.value += val;
    else outItems.push({ kind: "adj", value: val });
  };
  const pushCode = (code: number) => {
    const prev = outItems.at(-1);
    if (prev?.kind === "codes") prev.codes.push(code);
    else outItems.push({ kind: "codes", codes: [code] });
  };
  const hFactor = gs.hScale / 100;
  const textScale: Matrix6 = [gs.fontSize * hFactor, 0, 0, gs.fontSize, 0, gs.rise];
  const safeFs = Math.abs(gs.fontSize) > 1e-6 ? gs.fontSize : 1;

  for (const item of items) {
    if (item.kind === "number") {
      const tx = (-item.value / 1000) * gs.fontSize * hFactor;
      curTm = multiplyMatrices(curTm, [1, 0, 0, 1, tx, 0]);
      pushAdj(item.value);
      continue;
    }
    if (item.kind !== "literal" && item.kind !== "hex") continue;
    for (const code of extractGlyphCodes(item.bytes, font.codeBytes)) {
      const trm = multiplyMatrices(gs.ctm, multiplyMatrices(curTm, textScale));
      const { w0, pageBox } = measureGlyphInPageSpace(font, code, trm);
      const cx = (pageBox.left + pageBox.right) / 2;
      const cy = (pageBox.bottom + pageBox.top) / 2;
      const hit = boxes.some((b) => cx >= b.left && cx <= b.right && cy >= b.bottom && cy <= b.top);
      const extraSpace = gs.charSpace + (code === 32 ? gs.wordSpace : 0);
      const tx = (w0 * gs.fontSize + extraSpace) * hFactor;
      if (hit) {
        dropped += 1;
        pushAdj(-1000 * (w0 + extraSpace / safeFs));
      } else {
        pushCode(code);
      }
      curTm = multiplyMatrices(curTm, [1, 0, 0, 1, tx, 0]);
    }
  }
  return { out: formatTjArray(outItems, font.codeBytes), nextTm: curTm, dropped };
}

function subpathPageBox(sub: SubPathBuf, ctm: Matrix6, strokePad: number): PdfBox | null {
  if (sub.pts.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of sub.pts) {
    const tx = ctm[0] * x + ctm[2] * y + ctm[4];
    const ty = ctm[1] * x + ctm[3] * y + ctm[5];
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }
  return {
    left: minX - strokePad,
    bottom: minY - strokePad,
    right: maxX + strokePad,
    top: maxY + strokePad,
  };
}

function isStructuralSubpath(sub: SubPathBuf, box: PdfBox, boxes: readonly PdfBox[]): boolean {
  const pw = Math.max(0, box.right - box.left);
  const ph = Math.max(0, box.top - box.bottom);
  const area = pw * ph;
  if (area <= 0 || sub.hasBezier || sub.segCount > 6) return false;
  let covered = 0;
  for (const b of boxes) {
    const ix = Math.max(0, Math.min(box.right, b.right) - Math.max(box.left, b.left));
    const iy = Math.max(0, Math.min(box.top, b.top) - Math.max(box.bottom, b.bottom));
    covered += ix * iy;
  }
  if (covered >= area * 0.5) return false;
  return pw <= 3 || ph <= 3 || sub.segCount <= 5;
}

function flushClipOnlyPath(
  allOps: string,
  subpaths: SubPathBuf[],
  pendingClip: string | null,
  ctm: Matrix6,
  out: string[],
): { newClip: PdfBox | null } {
  if (!pendingClip) {
    if (allOps) out.push(`${allOps}\nn`);
    return { newClip: null };
  }
  const union = subpaths
    .map((s) => subpathPageBox(s, ctm, 0))
    .filter((b): b is PdfBox => b !== null);
  const newClip = union.length
    ? union.reduce((acc, b) => ({
        left: Math.min(acc.left, b.left),
        bottom: Math.min(acc.bottom, b.bottom),
        right: Math.max(acc.right, b.right),
        top: Math.max(acc.top, b.top),
      }))
    : null;
  out.push(`${allOps}\n${pendingClip} n`);
  return { newClip };
}

export function flushPath(
  op: string,
  subpaths: SubPathBuf[],
  pendingClip: string | null,
  gs: GraphicsState,
  ctx: StreamRewriteContext,
  out: string[],
  markTouched: () => void,
): { newClip: PdfBox | null } {
  const allOps = subpaths.flatMap((s) => s.ops).join("\n");
  if (op === "n") return flushClipOnlyPath(allOps, subpaths, pendingClip, gs.ctm, out);
  const strokePad = STROKE_OPS.has(op) ? gs.lineWidth * 0.5 * Math.hypot(gs.ctm[0], gs.ctm[1]) : 0;
  const kept: SubPathBuf[] = [];
  let dropped = 0;
  for (const sub of subpaths) {
    const b = subpathPageBox(sub, gs.ctm, strokePad);
    if (
      !b ||
      !ctx.boxes.some((m) => boxesIntersect(b, m)) ||
      isStructuralSubpath(sub, b, ctx.boxes)
    ) {
      kept.push(sub);
    } else {
      dropped += 1;
    }
  }
  if (dropped === 0) {
    out.push(`${allOps}\n${pendingClip ? `${pendingClip} ` : ""}${op}`);
    return { newClip: null };
  }
  ctx.modified = true;
  ctx.removedCount += dropped;
  markTouched();
  if (pendingClip) out.push(`${allOps}\n${pendingClip} n`);
  if (kept.length > 0) out.push(`${kept.flatMap((s) => s.ops).join("\n")}\n${op}`);
  return { newClip: null };
}

function parseDictEntry(dict: string, key: string): string | undefined {
  const re = new RegExp(
    `\\${key}\\s*(<<[\\s\\S]*?>>|\\[[^\\]]*\\]|\\d+\\s+\\d+\\s+R|\\/[^\\s/<>[\\]()%]+|[+-]?\\d+\\.?\\d*)`,
  );
  return re.exec(dict)?.[1]?.trim();
}

function patchSubResource(
  resDict: string,
  key: "/XObject" | "/Properties",
  extras: Map<string, number>,
  ctx: StreamRewriteContext,
): string {
  if (extras.size === 0) return resDict;
  const ref = new RegExp(`\\${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(resDict)?.[1];
  const base = ref
    ? (ctx.objMap.get(Number.parseInt(ref, 10)) ?? "<< >>")
    : (parseDictEntry(resDict, key) ?? "<< >>");
  const nextSub = base.replace(
    />>\s*$/,
    ` ${[...extras.entries()].map(([k, v]) => `/${k} ${v} 0 R`).join(" ")} >>`,
  );
  const id = ctx.allocObjNum();
  ctx.objMap.set(id, nextSub);
  ctx.rawObjMap.set(id, encodeRawLatin1(nextSub));
  return stripBalancedPdfDictEntry(resDict, key).text.replace(/>>\s*$/, ` ${key} ${id} 0 R >>`);
}

function cloneFormObject(
  formObjNum: number,
  newStreamBytes: Uint8Array,
  extraXObjects: Map<string, number>,
  extraProps: Map<string, number>,
  ctx: StreamRewriteContext,
): number {
  const oldDict = ctx.objMap.get(formObjNum) ?? "<< /Type /XObject /Subtype /Form >>";
  const compressed = zlibDeflateSync(newStreamBytes);
  let nextDict = stripBalancedPdfDictEntry(oldDict, "/Length").text;
  nextDict = stripBalancedPdfDictEntry(nextDict, "/Filter").text;
  nextDict = stripBalancedPdfDictEntry(nextDict, "/DecodeParms").text;
  if (extraXObjects.size > 0 || extraProps.size > 0) {
    const resRef = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(nextDict)?.[1];
    let patched = resRef
      ? (ctx.objMap.get(Number.parseInt(resRef, 10)) ?? "<< >>")
      : (parseDictEntry(nextDict, "/Resources") ?? "<< >>");
    patched = patchSubResource(patched, "/XObject", extraXObjects, ctx);
    patched = patchSubResource(patched, "/Properties", extraProps, ctx);
    const rObj = ctx.allocObjNum();
    ctx.objMap.set(rObj, patched);
    ctx.rawObjMap.set(rObj, encodeRawLatin1(patched));
    nextDict = stripBalancedPdfDictEntry(nextDict, "/Resources").text.replace(
      />>\s*$/,
      ` /Resources ${rObj} 0 R >>`,
    );
  }
  nextDict = nextDict.replace(
    />>\s*$/,
    ` /Filter /FlateDecode /Length ${compressed.byteLength} >>`,
  );
  const h = encodeRawLatin1(`${nextDict}\nstream\n`);
  const t = encodeRawLatin1("\nendstream");
  const body = new Uint8Array(h.length + compressed.byteLength + t.length);
  body.set(h, 0);
  body.set(compressed, h.length);
  body.set(t, h.length + compressed.byteLength);
  const newId = ctx.allocObjNum();
  ctx.objMap.set(newId, nextDict);
  ctx.rawObjMap.set(newId, body);
  return newId;
}

export function handleDoOperator(
  operands: readonly StreamToken[],
  resources: ResolvedResources,
  gs: GraphicsState,
  ctx: StreamRewriteContext,
  extraXObjects: Map<string, number>,
  out: string[],
  depth: number,
  markTouched: () => void,
  recurse: (
    bytes: Uint8Array,
    res: ResolvedResources,
    ctm: Matrix6,
    ctx: StreamRewriteContext,
    depth: number,
  ) => RewriteStreamResult | null,
): boolean | "changed" {
  const nameTok = operands.at(-1);
  const name = nameTok?.kind === "name" ? decodePdfName(nameTok.raw) : "";
  const xoNum = resources.xObjects.get(name);
  if (xoNum === undefined) return false;
  const xoDict = ctx.objMap.get(xoNum) ?? "";
  if (/\/Subtype\s*\/Image\b/.test(xoDict)) {
    const imgBox = transformPdfBox({ left: 0, bottom: 0, right: 1, top: 1 }, gs.ctm);
    if (ctx.boxes.some((b) => boxesIntersect(imgBox, b))) {
      ctx.modified = true;
      ctx.removedCount += 1;
      markTouched();
      return "changed";
    }
    out.push(`${operands.map((o) => o.raw).join(" ")} Do`);
    return true;
  }
  if (!/\/Subtype\s*\/Form\b/.test(xoDict)) {
    out.push(`${operands.map((o) => o.raw).join(" ")} Do`);
    return true;
  }
  const matNums =
    parseDictEntry(xoDict, "/Matrix")
      ?.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)
      ?.map(Number) ?? [];
  const formMat: Matrix6 =
    matNums.length === 6
      ? [matNums[0], matNums[1], matNums[2], matNums[3], matNums[4], matNums[5]]
      : IDENTITY_MATRIX;
  const formCtm = multiplyMatrices(gs.ctm, formMat);
  const bbNums =
    parseDictEntry(xoDict, "/BBox")
      ?.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)
      ?.map(Number) ?? [];
  const localBBox: PdfBox =
    bbNums.length === 4
      ? {
          left: Math.min(bbNums[0], bbNums[2]),
          bottom: Math.min(bbNums[1], bbNums[3]),
          right: Math.max(bbNums[0], bbNums[2]),
          top: Math.max(bbNums[1], bbNums[3]),
        }
      : { left: 0, bottom: 0, right: 1e6, top: 1e6 };
  if (!ctx.boxes.some((b) => boxesIntersect(transformPdfBox(localBBox, formCtm), b))) {
    out.push(`${operands.map((o) => o.raw).join(" ")} Do`);
    return true;
  }
  const xoBody = ctx.rawObjMap.get(xoNum);
  const sp = xoBody ? splitObjectStream(xoBody) : null;
  const decoded =
    xoBody && sp
      ? decodeContentStreamBytes(xoBody.subarray(sp.dataStart, sp.dataEnd), xoDict)
      : null;
  if (!decoded) return false;
  const formRes = resolveEffectiveResources(xoDict, ctx.objMap, resources);
  const formOut = recurse(decoded, formRes, formCtm, ctx, depth + 1);
  if (!formOut) return false;
  if (formOut.changed) {
    const newId = cloneFormObject(
      xoNum,
      formOut.bytes,
      formOut.extraXObjects,
      formOut.extraProperties,
      ctx,
    );
    const alias = `Fm_R${newId}`;
    extraXObjects.set(alias, newId);
    out.push(`/${alias} Do`);
    return "changed";
  }
  out.push(`${operands.map((o) => o.raw).join(" ")} Do`);
  return true;
}
