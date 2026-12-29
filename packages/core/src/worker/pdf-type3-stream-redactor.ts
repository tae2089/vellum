import type { ResolvedResources } from "./pdf-type3-font-metrics.js";
import {
  cloneState,
  getFontMetrics,
  handleEmc,
  intersectClip,
  mcDictHasMatchingSecret,
  pushPathCommand,
  stripMcPropsDict,
} from "./pdf-type3-stream-helpers.js";
import {
  flushPath,
  formatNum,
  type GraphicsState,
  handleDoOperator,
  type McFrame,
  processTextArray,
  type RewriteStreamResult,
  type StreamRewriteContext,
  type SubPathBuf,
} from "./pdf-type3-stream-ops.js";
import {
  decodePdfName,
  encodeContentText,
  type StreamToken,
  tokenizeContentStream,
} from "./pdf-type3-stream-tokenizer.js";
import type { PdfBox } from "./pdfium-redaction.js";
import {
  boxesIntersect,
  IDENTITY_MATRIX,
  type Matrix6,
  multiplyMatrices,
  transformPdfBox,
} from "./pdfium-redaction-geometry.js";

export type { RewriteStreamResult, StreamRewriteContext };

const MAX_FORM_DEPTH = 32;
const PAINT_OPS = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*"]);
const PATH_OPS = new Set(["m", "l", "c", "v", "y", "h", "re"]);

const NUMERIC_TEXT_STATE_OPS = new Map<
  string,
  "lineWidth" | "charSpace" | "wordSpace" | "hScale" | "leading" | "rise"
>([
  ["w", "lineWidth"],
  ["Tc", "charSpace"],
  ["Tw", "wordSpace"],
  ["Tz", "hScale"],
  ["TL", "leading"],
  ["Ts", "rise"],
]);

interface StreamWalkState {
  stack: GraphicsState[];
  gs: GraphicsState;
  tm: Matrix6;
  tlm: Matrix6;
  operands: StreamToken[];
  out: string[];
  subpaths: SubPathBuf[];
  pendingClip: string | null;
  mcStack: McFrame[];
  extraXObjects: Map<string, number>;
  extraProperties: Map<string, number>;
  localChanged: boolean;
  resources: ResolvedResources;
  ctx: StreamRewriteContext;
  depth: number;
}

function emitCurrentOp(st: StreamWalkState, op: string): void {
  st.out.push(st.operands.length ? `${st.operands.map((o) => o.raw).join(" ")} ${op}` : op);
}

function markWalkTouched(st: StreamWalkState): void {
  st.localChanged = true;
  for (const f of st.mcStack) f.touched = true;
}

function applyGraphicsOrTextStateOp(st: StreamWalkState, op: string, nums: number[]): boolean {
  if (op === "q") {
    st.stack.push(cloneState(st.gs));
  } else if (op === "Q") {
    st.gs = st.stack.pop() ?? st.gs;
  } else if (op === "cm" && nums.length === 6) {
    st.gs.ctm = multiplyMatrices(st.gs.ctm, [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]]);
  } else if (op === "BT") {
    st.tm = [...IDENTITY_MATRIX];
    st.tlm = [...IDENTITY_MATRIX];
  } else if (op === "Tf" && st.operands.length >= 2) {
    const nameTok = st.operands[st.operands.length - 2];
    const sizeTok = st.operands[st.operands.length - 1];
    if (nameTok?.kind === "name") st.gs.fontName = decodePdfName(nameTok.raw);
    if (sizeTok?.kind === "number") st.gs.fontSize = sizeTok.value;
    const font = getFontMetrics(st.gs.fontName, st.resources, st.ctx);
    if (font) st.ctx.touchedFonts.add(font.objNum);
  } else {
    const key = NUMERIC_TEXT_STATE_OPS.get(op);
    if (!key || nums.length < 1) return false;
    st.gs[key] = nums[0];
  }
  emitCurrentOp(st, op);
  return true;
}

function applyTextPositionOp(st: StreamWalkState, op: string, nums: number[]): boolean {
  if ((op === "Td" || op === "TD") && nums.length >= 2) {
    if (op === "TD") st.gs.leading = -nums[1];
    st.tlm = multiplyMatrices(st.tlm, [1, 0, 0, 1, nums[0], nums[1]]);
    st.tm = [...st.tlm];
  } else if (op === "Tm" && nums.length === 6) {
    st.tm = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    st.tlm = [...st.tm];
  } else if (op === "T*") {
    st.tlm = multiplyMatrices(st.tlm, [1, 0, 0, 1, 0, -st.gs.leading]);
    st.tm = [...st.tlm];
  } else {
    return false;
  }
  emitCurrentOp(st, op);
  return true;
}

function applyTextShowingOp(st: StreamWalkState, op: string, nums: number[]): boolean | null {
  if (op !== "Tj" && op !== "TJ" && op !== "'" && op !== '"') return false;
  const font = getFontMetrics(st.gs.fontName, st.resources, st.ctx);
  if (!font) return null;
  let prefix = "";
  if (op === '"' || op === "'") {
    if (op === '"') {
      st.gs.wordSpace = nums[0] ?? 0;
      st.gs.charSpace = nums[1] ?? 0;
      prefix = `${formatNum(st.gs.wordSpace)} Tw ${formatNum(st.gs.charSpace)} Tc `;
    }
    st.tlm = multiplyMatrices(st.tlm, [1, 0, 0, 1, 0, -st.gs.leading]);
    st.tm = [...st.tlm];
    prefix += "T*\n";
  }
  const arg = st.operands.at(-1);
  const items = op === "TJ" && arg?.kind === "array" ? arg.items : arg ? [arg] : [];
  const res = processTextArray(items, font, st.gs, st.tm, st.ctx.boxes);
  st.tm = res.nextTm;
  if (res.dropped > 0) {
    st.ctx.modified = true;
    st.ctx.removedCount += res.dropped;
    st.ctx.droppedTextCount += res.dropped;
    if (st.depth > 0) st.ctx.droppedInFormCount += res.dropped;
    markWalkTouched(st);
    st.out.push(`${prefix}${res.out}`);
  } else {
    emitCurrentOp(st, op);
  }
  return true;
}

function applyPathOrPaintOp(st: StreamWalkState, op: string): boolean {
  if (PATH_OPS.has(op)) {
    pushPathCommand(op, st.operands, st.subpaths);
    return true;
  }
  if (op === "W" || op === "W*") {
    st.pendingClip = op;
    return true;
  }
  if (op === "n" || PAINT_OPS.has(op)) {
    const { newClip } = flushPath(op, st.subpaths, st.pendingClip, st.gs, st.ctx, st.out, () =>
      markWalkTouched(st),
    );
    st.gs.clipBox = intersectClip(st.gs.clipBox, newClip);
    st.subpaths = [];
    st.pendingClip = null;
    return true;
  }
  if (op === "sh") {
    if (!st.gs.clipBox || st.ctx.boxes.some((b) => boxesIntersect(st.gs.clipBox as PdfBox, b))) {
      st.ctx.modified = true;
      st.ctx.removedCount += 1;
      markWalkTouched(st);
    } else emitCurrentOp(st, op);
    return true;
  }
  return false;
}

function applyMarkedContentOp(st: StreamWalkState, op: string): boolean {
  if (op === "BMC" || op === "BDC") {
    const propTok = op === "BDC" ? st.operands.at(-1) : undefined;
    st.mcStack.push({
      outIndex: st.out.length,
      propsRaw: propTok?.kind === "dict" ? propTok.raw : null,
      propsName: propTok?.kind === "name" ? decodePdfName(propTok.raw) : null,
      touched: false,
    });
    emitCurrentOp(st, op);
    return true;
  }
  if (op === "EMC") {
    if (handleEmc(st.mcStack.pop(), st.resources, st.ctx, st.extraProperties, st.out)) {
      st.localChanged = true;
    }
    emitCurrentOp(st, op);
    return true;
  }
  if (op === "DP") {
    const propTok = st.operands.at(-1);
    if (propTok?.kind === "dict" && mcDictHasMatchingSecret(propTok.raw, st.ctx.redactedTokens)) {
      const stripped = stripMcPropsDict(propTok.raw);
      st.out.push(
        `${st.operands
          .slice(0, -1)
          .map((o) => o.raw)
          .join(" ")} ${stripped} DP`.trim(),
      );
      st.localChanged = true;
    } else emitCurrentOp(st, op);
    return true;
  }
  return false;
}

function dispatchStreamOp(st: StreamWalkState, op: string): boolean {
  const nums = st.operands.filter((o) => o.kind === "number").map((o) => o.value);
  if (
    applyGraphicsOrTextStateOp(st, op, nums) ||
    applyTextPositionOp(st, op, nums) ||
    applyPathOrPaintOp(st, op) ||
    applyMarkedContentOp(st, op)
  ) {
    return true;
  }
  const textRes = applyTextShowingOp(st, op, nums);
  if (textRes === null) return false;
  if (textRes) return true;
  if (op === "Do" && st.operands.length >= 1) {
    const r = handleDoOperator(
      st.operands,
      st.resources,
      st.gs,
      st.ctx,
      st.extraXObjects,
      st.out,
      st.depth,
      () => markWalkTouched(st),
      redactContentStream,
    );
    if (r === false) return false;
    if (r === "changed") st.localChanged = true;
    return true;
  }
  emitCurrentOp(st, op);
  return true;
}

/**
 * Redacts text (preserving sibling glyph positions via exact `TJ` adjustments), overlapping
 * images, inline images, non-structural vector paths, shadings, Form XObjects, and marked-content
 * `/ActualText`/`/Alt`/`/E` properties directly inside a PDF content stream (#3946).
 */
export function redactContentStream(
  streamBytes: Uint8Array,
  resources: ResolvedResources,
  initialCtm: Matrix6,
  ctx: StreamRewriteContext,
  depth = 0,
): RewriteStreamResult | null {
  if (depth > MAX_FORM_DEPTH) return null;
  const tokens = tokenizeContentStream(streamBytes);
  if (!tokens) return null;
  const st: StreamWalkState = {
    stack: [],
    gs: {
      ctm: [...initialCtm],
      lineWidth: 1,
      clipBox: null,
      fontName: "",
      fontSize: 12,
      charSpace: 0,
      wordSpace: 0,
      hScale: 100,
      leading: 0,
      rise: 0,
    },
    tm: [...IDENTITY_MATRIX],
    tlm: [...IDENTITY_MATRIX],
    operands: [],
    out: [],
    subpaths: [],
    pendingClip: null,
    mcStack: [],
    extraXObjects: new Map(),
    extraProperties: new Map(),
    localChanged: false,
    resources,
    ctx,
    depth,
  };
  for (const tok of tokens) {
    if (tok.kind === "inline-image") {
      const imgBox = transformPdfBox({ left: 0, bottom: 0, right: 1, top: 1 }, st.gs.ctm);
      if (ctx.boxes.some((b) => boxesIntersect(imgBox, b))) {
        ctx.modified = true;
        ctx.removedCount += 1;
        markWalkTouched(st);
      } else st.out.push(tok.raw);
      st.operands.length = 0;
      continue;
    }
    if (tok.kind !== "op") {
      st.operands.push(tok);
      continue;
    }
    if (!dispatchStreamOp(st, tok.raw)) return null;
    st.operands.length = 0;
  }
  return {
    bytes: encodeContentText(st.out.join("\n")),
    extraXObjects: st.extraXObjects,
    extraProperties: st.extraProperties,
    changed: st.localChanged,
  };
}
