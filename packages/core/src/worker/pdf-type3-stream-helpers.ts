import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  type FontMetrics,
  parseFontMetrics,
  type ResolvedResources,
} from "./pdf-type3-font-metrics.js";
import type {
  GraphicsState,
  McFrame,
  StreamRewriteContext,
  SubPathBuf,
} from "./pdf-type3-stream-ops.js";
import { decodePdfTextValue, type StreamToken } from "./pdf-type3-stream-tokenizer.js";
import type { PdfBox } from "./pdfium-redaction.js";

function matchesAnyToken(text: string, tokens: readonly string[]): boolean {
  if (!text || tokens.length === 0) return false;
  const lower = text.toLowerCase();
  return tokens.some((t) => {
    const lt = t.trim().toLowerCase();
    return lt.length > 0 && lower.includes(lt);
  });
}

export function stripMcPropsDict(dict: string): string {
  let out = dict;
  for (const key of ["/ActualText", "/Alt", "/E"]) out = stripBalancedPdfDictEntry(out, key).text;
  return out;
}

export function mcDictHasMatchingSecret(dict: string, tokens: readonly string[]): boolean {
  for (const key of ["/ActualText", "/Alt", "/E"]) {
    const m = new RegExp(`\\${key}\\s*(\\((?:\\\\.|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]*>)`).exec(dict);
    if (m?.[1] && matchesAnyToken(decodePdfTextValue(m[1]), tokens)) return true;
  }
  return false;
}

export function cloneState(s: GraphicsState): GraphicsState {
  return { ...s, ctm: [...s.ctm], clipBox: s.clipBox ? { ...s.clipBox } : null };
}

export function getFontMetrics(
  name: string,
  resources: ResolvedResources,
  ctx: StreamRewriteContext,
): FontMetrics | null {
  const objNum = resources.fonts.get(name);
  if (objNum === undefined) return null;
  if (!ctx.fontCache.has(objNum)) {
    ctx.fontCache.set(objNum, parseFontMetrics(objNum, ctx.objMap, ctx.rawObjMap));
  }
  return ctx.fontCache.get(objNum) ?? null;
}

export function pushPathCommand(
  op: string,
  operands: readonly StreamToken[],
  subpaths: SubPathBuf[],
): void {
  const raw = `${operands.map((o) => o.raw).join(" ")} ${op}`;
  const nums = operands.filter((o) => o.kind === "number").map((o) => o.value);
  if (op === "m" || op === "re" || subpaths.length === 0) {
    subpaths.push({ ops: [], pts: [], hasBezier: false, segCount: 0 });
  }
  const cur = subpaths[subpaths.length - 1];
  cur.ops.push(raw);
  cur.segCount += 1;
  if (op === "re" && nums.length >= 4) {
    const [x, y, w, h] = nums;
    cur.pts.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]);
  } else if (op === "c" || op === "v" || op === "y") {
    cur.hasBezier = true;
    for (let k = 0; k + 1 < nums.length; k += 2) cur.pts.push([nums[k], nums[k + 1]]);
  } else if (nums.length >= 2) {
    cur.pts.push([nums[0], nums[1]]);
  }
}

export function handleEmc(
  frame: McFrame | undefined,
  resources: ResolvedResources,
  ctx: StreamRewriteContext,
  extraProperties: Map<string, number>,
  out: string[],
): boolean {
  if (!frame) return false;
  const hit =
    frame.touched ||
    (frame.propsRaw !== null && mcDictHasMatchingSecret(frame.propsRaw, ctx.redactedTokens));
  if (!hit) return false;
  if (frame.propsRaw) {
    const stripped = stripMcPropsDict(frame.propsRaw);
    if (stripped !== frame.propsRaw) {
      out[frame.outIndex] = out[frame.outIndex].replace(frame.propsRaw, stripped);
      return true;
    }
    return false;
  }
  if (!frame.propsName) return false;
  const pObjNum = resources.properties.get(frame.propsName);
  const pDict = pObjNum !== undefined ? ctx.objMap.get(pObjNum) : undefined;
  if (!pDict) return false;
  const stripped = stripMcPropsDict(pDict);
  if (stripped === pDict) return false;
  const newId = ctx.allocObjNum();
  ctx.objMap.set(newId, stripped);
  ctx.rawObjMap.set(newId, encodeRawLatin1(stripped));
  const alias = `Pr_R${newId}`;
  extraProperties.set(alias, newId);
  out[frame.outIndex] = out[frame.outIndex].replace(`/${frame.propsName}`, `/${alias}`);
  return true;
}

export function intersectClip(current: PdfBox | null, next: PdfBox | null): PdfBox | null {
  if (!next) return current;
  if (!current) return next;
  return {
    left: Math.max(current.left, next.left),
    bottom: Math.max(current.bottom, next.bottom),
    right: Math.min(current.right, next.right),
    top: Math.min(current.top, next.top),
  };
}
