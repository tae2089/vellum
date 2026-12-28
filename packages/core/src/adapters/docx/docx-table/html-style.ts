/** What `style` attributes and `<font color>` say about text, inherited through open elements. */
export interface HtmlTextStyle {
  color?: string;
  halfPoints?: number;
  /** The background, drawn behind text and table cells (#3723). */
  fill?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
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

/** Rules of `<style>` sheets for a tag, a class or both; other selectors are left out. */
export interface HtmlRule {
  tag: string;
  className: string;
  body: string;
}

const SIMPLE = /^([a-z][a-z0-9]*)?(?:\.([\w-]+))?$/i;

export function sheetRules(html: string): HtmlRule[] {
  const rules: HtmlRule[] = [];
  for (const [, sheet = ""] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    for (const [, selectors = "", body = ""] of sheet
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/([^{}]+)\{([^{}]*)\}/g))
      for (const selector of selectors.split(",")) {
        const [whole, tag = "", className = ""] = SIMPLE.exec(selector.trim()) ?? [];
        if (whole) rules.push({ tag: tag.toLowerCase(), className, body });
      }
  return rules;
}

/** The rules that match, weakest first: by tag, then by class, then by both. */
function matching(tag: string, token: string, rules: readonly HtmlRule[]): string[] {
  const classes = new Set(attribute(token, "class").split(/\s+/).filter(Boolean));
  const weight = (rule: HtmlRule) => (rule.className ? 2 : 0) + (rule.tag ? 1 : 0);
  return rules
    .filter((rule) => !rule.tag || rule.tag === tag)
    .filter((rule) => !rule.className || classes.has(rule.className))
    .sort((a, b) => weight(a) - weight(b))
    .map((rule) => rule.body);
}

function declare(style: HtmlTextStyle, name: string, value: string): void {
  const text = value.trim().toLowerCase();
  if (name === "color" || name === "background-color" || name === "background") {
    const found = color(value);
    if (found) style[name === "color" ? "color" : "fill"] = found;
  } else if (name === "font-size") {
    style.halfPoints = halfPoints(value) ?? style.halfPoints;
  } else if (name === "font-weight") {
    style.bold = text === "bold" || text === "bolder" || Number(text) >= 600;
  } else if (name === "font-style") {
    style.italic = text === "italic" || text === "oblique";
  } else if (name === "text-decoration") {
    style.underline = text.includes("underline");
  }
}

/** The style an opening tag adds to the one around it. */
export function elementStyle(
  name: string,
  token: string,
  inherited: HtmlTextStyle,
  rules: readonly HtmlRule[],
): HtmlTextStyle {
  const style = { ...inherited };
  const own = color(attribute(token, "color"));
  if (own) style.color = own;
  for (const body of [...matching(name, token, rules), attribute(token, "style")])
    for (const declaration of body.split(";")) {
      const [property = "", value = ""] = declaration.split(":");
      declare(style, property.trim().toLowerCase(), value);
    }
  return style;
}
