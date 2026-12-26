const BS_SENTINEL = "\uE000BS\uE001";
const LB_SENTINEL = "\uE000LB\uE001";
const RB_SENTINEL = "\uE000RB\uE001";

function decodeInlineSpecialCodes(raw: string): string {
  return raw
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/%%%/g, "%")
    .replace(/%%d/gi, "°")
    .replace(/%%c/gi, "Ø")
    .replace(/%%p/gi, "±")
    .replace(/%%[uo]/gi, "");
}

function restoreSentinels(text: string): string {
  return text
    .replaceAll(BS_SENTINEL, "\\")
    .replaceAll(LB_SENTINEL, "{")
    .replaceAll(RB_SENTINEL, "}");
}

/** Decodes DXF `TEXT` inline escapes (`\U+XXXX`, `%%c`, `%%d`, `%%p`) while preserving literal `\\` and `;`. */
export function cleanDxfText(raw: string): string {
  const protectedText = raw.replaceAll("\\\\", BS_SENTINEL);
  return restoreSentinels(decodeInlineSpecialCodes(protectedText));
}

/** Decodes DXF `MTEXT` / `DIMENSION` formatting without eating text after zero-arg codes or dropping `\S` fractions (#1211). */
export function cleanMtext(raw: string): string {
  const protectedText = raw
    .replaceAll("\\\\", BS_SENTINEL)
    .replaceAll("\\{", LB_SENTINEL)
    .replaceAll("\\}", RB_SENTINEL);
  const formatted = protectedText
    .replace(/\\S([^;]*);/g, (_m, body: string) => body.replace(/[#^]/g, "/"))
    .replace(/\\P/g, " ")
    .replace(/\\~/g, " ")
    .replace(/\\[LlOoKk]/g, "")
    .replace(/\\[pfFcCHWTQA][^;]*;/g, "")
    .replace(/[{}]/g, "");
  return restoreSentinels(decodeInlineSpecialCodes(formatted)).trim();
}

/** Maps AutoCAD `MTEXT` attachment point (group code 71: 1..9) to `{ hAlign, vAlign }` (#1492). */
export function resolveMtextAttachment(attachmentPoint: number): {
  hAlign: number;
  vAlign: number;
} {
  const pt = Math.trunc(attachmentPoint);
  if (pt < 1 || pt > 9) return { hAlign: 0, vAlign: 3 };
  const hAlign = (pt - 1) % 3; // 0: left, 1: center, 2: right
  const row = Math.floor((pt - 1) / 3); // 0: top, 1: middle, 2: bottom
  const vAlign = row === 0 ? 3 : row === 1 ? 2 : 1;
  return { hAlign, vAlign };
}
