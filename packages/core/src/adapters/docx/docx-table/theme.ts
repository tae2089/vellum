import { getXmlAttr, matchTagBlocks, normalizeHexColor } from "../docx-xml.js";

interface Theme {
  colors: ReadonlyMap<string, string>;
  fonts: ReadonlyMap<string, string>;
}

/** `w:themeColor` names that differ from the `a:clrScheme` element names. */
const COLOR_ALIASES: Record<string, string> = {
  dark1: "dk1",
  light1: "lt1",
  dark2: "dk2",
  light2: "lt2",
  text1: "dk1",
  background1: "lt1",
  text2: "dk2",
  background2: "lt2",
  tx1: "dk1",
  bg1: "lt1",
  tx2: "dk2",
  bg2: "lt2",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
};

const SCHEME = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3"].concat([
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
]);

function typeface(xml: string, tag: string): string {
  return getXmlAttr(matchTagBlocks(xml, tag)[0]?.header ?? "", "typeface") ?? "";
}

function parseTheme(themeXml: string): Theme {
  const colors = new Map<string, string>();
  const scheme = matchTagBlocks(themeXml, "a:clrScheme")[0]?.body ?? "";
  for (const name of SCHEME) {
    const body = matchTagBlocks(scheme, `a:${name}`)[0]?.body ?? "";
    const srgb = matchTagBlocks(body, "a:srgbClr")[0];
    const raw = srgb
      ? getXmlAttr(srgb.header, "val")
      : getXmlAttr(matchTagBlocks(body, "a:sysClr")[0]?.header ?? "", "lastClr");
    const color = normalizeHexColor(raw);
    if (color) colors.set(name, color.slice(1));
  }
  const fonts = new Map<string, string>();
  for (const kind of ["major", "minor"]) {
    const body = matchTagBlocks(themeXml, `a:${kind}Font`)[0]?.body ?? "";
    const hangul = matchTagBlocks(body, "a:font").find(
      ({ header }) => getXmlAttr(header, "script") === "Hang",
    );
    const latin = typeface(body, "a:latin");
    fonts.set(`${kind}Ascii`, latin);
    fonts.set(`${kind}HAnsi`, latin);
    fonts.set(
      `${kind}EastAsia`,
      typeface(body, "a:ea") || (getXmlAttr(hangul?.header ?? "", "typeface") ?? ""),
    );
    fonts.set(`${kind}Bidi`, typeface(body, "a:cs"));
  }
  return { colors, fonts };
}

/** `themeTint` lightens towards white and `themeShade` darkens, both as a hex fraction. */
function adjust(hex: string, tint: string | null, shade: string | null): string {
  const scale = (value: string | null) => (value ? Number.parseInt(value, 16) / 255 : 1);
  const [t, s] = [scale(tint), scale(shade)];
  return [0, 2, 4]
    .map((i) => {
      const channel = Number.parseInt(hex.slice(i, i + 2), 16) * s;
      return Math.round(channel * t + 255 * (1 - t))
        .toString(16)
        .padStart(2, "0");
    })
    .join("");
}

/** The literal attribute a theme reference stands for, when the element lacks it. */
function themedColor(attrs: string, theme: Theme, names: [string, string, string, string]) {
  const [reference, literal, tint, shade] = names;
  const name = getXmlAttr(attrs, reference);
  const current = getXmlAttr(attrs, literal);
  if (!name || (current && current !== "auto")) return attrs;
  const color = theme.colors.get(COLOR_ALIASES[name] ?? name);
  if (!color) return attrs;
  const value = adjust(color, getXmlAttr(attrs, tint), getXmlAttr(attrs, shade));
  const rest = attrs.replace(new RegExp(`\\s${literal}\\s*=\\s*("[^"]*"|'[^']*')`), "");
  return `${rest} ${literal}="${value}"`;
}

/** A theme font wins over the literal one written beside it (#2754). */
function themedFonts(attrs: string, theme: Theme): string {
  let out = attrs;
  for (const [reference, literal] of [
    ["w:asciiTheme", "w:ascii"],
    ["w:hAnsiTheme", "w:hAnsi"],
    ["w:eastAsiaTheme", "w:eastAsia"],
    ["w:cstheme", "w:cs"],
  ] as const) {
    const font = theme.fonts.get(getXmlAttr(out, reference) ?? "");
    if (!font) continue;
    const rest = out.replace(new RegExp(`\\s${literal}\\s*=\\s*("[^"]*"|'[^']*')`), "");
    out = `${rest} ${literal}="${font.replaceAll('"', "&quot;")}"`;
  }
  return out;
}

/** Border sides, the text border and the underline all name their colour `w:color` (#3443). */
const LINES = "top|left|bottom|right|start|end|insideH|insideV|between|bar|bdr|tl2br|tr2bl|u";
const THEMED_TAGS = new RegExp(`<w:(color|shd|rFonts|${LINES})(\\s[^>]*?)(\\/?)>`, "g");

function themedLine(attrs: string, theme: Theme): string {
  return themedColor(attrs, theme, ["w:themeColor", "w:color", "w:themeTint", "w:themeShade"]);
}

const EFFECT_SCHEME = /<w14:schemeClr\s+w14:val="(\w+)"\s*(?:\/>|>([\s\S]*?)<\/w14:schemeClr>)/g;

/** `w14` text effects name scheme colours the DrawingML way (#3452). */
function literalEffectColors(xml: string, theme: Theme): string {
  return xml.replace(EFFECT_SCHEME, (whole, name: string, children = "") => {
    const color = theme.colors.get(COLOR_ALIASES[name] ?? name);
    return color ? `<w14:srgbClr w14:val="${color}">${children}</w14:srgbClr>` : whole;
  });
}

const THEMED: Record<string, (attrs: string, theme: Theme) => string> = {
  color: (a, t) => themedColor(a, t, ["w:themeColor", "w:val", "w:themeTint", "w:themeShade"]),
  shd: (a, t) =>
    themedColor(a, t, ["w:themeFill", "w:fill", "w:themeFillTint", "w:themeFillShade"]),
  rFonts: themedFonts,
};

/**
 * Writes the theme's colours and fonts into the `w:color`, `w:shd`, `w:rFonts` and line
 * elements of a WordprocessingML part, so every later reader sees literal values (#2474, #2754).
 */
export function applyDocxTheme(xml: string, themeXml: string): string {
  if (!themeXml || !/theme|schemeClr/i.test(xml)) return xml;
  const theme = parseTheme(themeXml);
  return literalEffectColors(xml, theme).replace(
    THEMED_TAGS,
    (_, tag: string, attrs: string, close: string) =>
      `<w:${tag}${(THEMED[tag] ?? themedLine)(attrs, theme)}${close}>`,
  );
}
