/** Han, kana and Hangul; brackets and the long vowel mark keep lying along the line. */
const UPRIGHT =
  /(?![\u3008-\u301f\u30fc\uff08\uff09\uff3b\uff3d\uff5b\uff5d])([\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uff60])/u;

/**
 * Paints a run of a line turned a quarter clockwise: East Asian characters are turned back
 * one by one (#2821). `paint` draws a piece at `x` and returns its advance.
 */
export function drawUpright(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  baseline: number,
  fontSize: number,
  paint: (piece: string, x: number) => number,
): void {
  let at = x;
  for (const piece of text.split(UPRIGHT)) {
    if (!piece) continue;
    if (!UPRIGHT.test(piece)) {
      at += paint(piece, at);
      continue;
    }
    // Turn around the middle of the glyph box.
    const cx = at + fontSize / 2;
    const cy = baseline - fontSize * 0.35;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.translate(-cx, -cy);
    at += paint(piece, at);
    ctx.restore();
  }
}
