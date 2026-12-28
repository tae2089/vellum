/** What `style` attributes and `<font color>` say about text, inherited through open elements. */
export interface HtmlTextStyle {
  color?: string;
  halfPoints?: number;
}

const NAMED: Record<string, string> = {
  black: "000000",
  white: "FFFFFF",
  red: "FF0000",
  green: "008000",
  blue: "0000FF",
  yellow: "FFFF00",
  gray: "808080",
  grey: "808080",
  orange: "FFA500",
  purple: "800080",
  navy: "000080",
  maroon: "800000",
  teal: "008080",
  silver: "C0C0C0",
};

const hex2 = (value: number) => Math.min(255, value).toString(16).padStart(2, "0");

function color(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (short)
    return short
      .slice(1)
      .map((digit) => digit + digit)
      .join("")
      .toUpperCase();
  const long = /^#([0-9a-f]{6})$/.exec(text)?.[1];
  if (long) return long.toUpperCase();
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(text);
  if (rgb)
    return rgb
      .slice(1)
      .map((part) => hex2(Number(part)))
      .join("")
      .toUpperCase();
  return NAMED[text];
}

/** CSS lengths in points and pixels; other units are left to the inherited size. */
function halfPoints(value: string): number | undefined {
  const found = /^\s*([\d.]+)\s*(pt|px)\b/i.exec(value);
  if (!found) return;
  const points = Number(found[1]) * (found[2]?.toLowerCase() === "px" ? 0.75 : 1);
  return points > 0 && points <= 400 ? Math.round(points * 2) : undefined;
}

const attribute = (tag: string, name: string) => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return found?.[1] ?? found?.[2] ?? found?.[3] ?? "";
};

/** The style an opening tag adds to the one around it. */
export function elementStyle(tag: string, inherited: HtmlTextStyle): HtmlTextStyle {
  const style = { ...inherited };
  const own = color(attribute(tag, "color"));
  if (own) style.color = own;
  for (const declaration of attribute(tag, "style").split(";")) {
    const [property, value = ""] = declaration.split(":");
    const name = property?.trim().toLowerCase();
    const found = name === "color" ? color(value) : undefined;
    if (found) style.color = found;
    const size = name === "font-size" ? halfPoints(value) : undefined;
    if (size) style.halfPoints = size;
  }
  return style;
}
