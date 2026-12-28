import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PptxDashStyle } from "../pptx-types.js";

function dashRatio(raw: string | null): number | null {
  const token = raw?.trim() ?? "";
  if (!/^\+?(?:\d+(?:\.\d+)?%|\d+)$/.test(token)) return null;
  const ratio = Number.parseFloat(token) / (token.endsWith("%") ? 100 : 100000);
  return Number.isFinite(ratio) ? ratio : null;
}

/** Parses either a preset name or the custom dash/gap pairs in line-width units. */
export function parseDashStyle(
  lnBody: string | undefined,
  preserveSolid = false,
): PptxDashStyle | undefined {
  if (!lnBody) return undefined;
  const preset = matchTagBlocks(lnBody, "a:prstDash")[0];
  if (preset) {
    const val = getXmlAttr(preset.header, "val");
    return val && (preserveSolid || val !== "solid") ? val : undefined;
  }
  const custom = matchTagBlocks(lnBody, "a:custDash")[0];
  if (!custom) return undefined;
  const pattern: number[] = [];
  for (const stop of matchTagBlocks(custom.body, "a:ds")) {
    const dash = dashRatio(getXmlAttr(stop.header, "d"));
    const gap = dashRatio(getXmlAttr(stop.header, "sp"));
    if (dash === null || gap === null) return undefined;
    pattern.push(dash, gap);
  }
  return pattern.some((ratio) => ratio > 0) ? pattern : undefined;
}
