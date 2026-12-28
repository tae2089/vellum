import type { DocxRunStyle, DocxTabStop } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";

const LEADER_CHARS = { dot: ".", hyphen: "-", underscore: "_", middleDot: "·" };

export function buildTabLeader(
  leader: DocxTabStop["leader"],
  cursorX: number,
  gap: number,
  style: DocxRunStyle,
  measureText: (text: string, style: DocxRunStyle) => number,
): PositionedRun | undefined {
  if (!leader || leader === "none" || gap <= 2) return undefined;
  const runStyle = {
    ...style,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    doubleStrike: false,
  };
  const bounds = { x: cursorX + 1, width: gap - 2, style: runStyle };
  if (leader === "heavy") return { ...bounds, text: "", heavyTabLeader: true };
  const ch = LEADER_CHARS[leader];
  const unitWidth = Math.max(1.5, measureText(ch, runStyle));
  const count = Math.min(400, Math.floor(gap / unitWidth));
  return count > 0 ? { ...bounds, text: ch.repeat(count) } : undefined;
}
