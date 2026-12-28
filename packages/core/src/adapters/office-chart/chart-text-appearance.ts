import { extractSolidFillHex } from "../office-chart-format.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export interface ChartTextAppearance {
  color?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  face?: string;
}

function textToggle(attrs: string, key: "b" | "i"): boolean | undefined {
  const re =
    key === "b" ? /\bb\s*=\s*["'](0|1|false|true)["']/ : /\bi\s*=\s*["'](0|1|false|true)["']/;
  const value = re.exec(attrs)?.[1];
  return value === undefined ? undefined : value === "1" || value === "true";
}

export function parseChartTextAppearance(xml: string): ChartTextAppearance | undefined {
  const body = matchBalancedTags(xml, ["c:chart", "c:plotArea", "c:txPr", "c:extLst"]).find(
    ({ tag }) => tag === "c:txPr",
  )?.body;
  return parseTextAppearanceNode(matchBalancedTags(body ?? "", ["a:defRPr", "a:endParaRPr"])[0]);
}

export function parseTextAppearanceNode(
  props: { attrs: string; body: string } | undefined,
): ChartTextAppearance | undefined {
  if (!props) return undefined;
  const size = Number(/\bsz\s*=\s*["'](\d+)["']/.exec(props.attrs)?.[1]);
  const color = extractSolidFillHex(props.body);
  const face = /<a:latin\b[^>]*\btypeface\s*=\s*["']([\p{L}\p{N} _-]{1,64})["']/u.exec(
    props.body,
  )?.[1];
  const bold = textToggle(props.attrs, "b");
  const italic = textToggle(props.attrs, "i");
  return {
    ...(Number.isFinite(size) && size > 0 ? { size: size / 100 } : {}),
    ...(color ? { color } : {}),
    ...(face ? { face } : {}),
    ...(bold === undefined ? {} : { bold }),
    ...(italic === undefined ? {} : { italic }),
  };
}

export function chartTitleFont(size: number, style?: ChartTextAppearance): string {
  const weight = style?.bold === true ? 700 : style?.bold === false ? 400 : 600;
  const family = style?.face ? `"${style.face}", system-ui, sans-serif` : "system-ui, sans-serif";
  return `${style?.italic ? "italic " : ""}${weight} ${size}px ${family}`;
}
