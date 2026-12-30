import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../../docx/docx-xml-utils.js";
import { applyTint } from "../xlsx-colors.js";
import type { XlsxHeaderPictureStyle } from "./header-picture-effects.js";

export interface XlsxHeaderFooterPair {
  header?: string;
  footer?: string;
}

export interface XlsxHeaderPicture {
  path: string;
  width?: number;
  height?: number;
  style?: XlsxHeaderPictureStyle;
}

/** The saved print header and footer codes of a sheet, with their distance from the paper edge. */
export interface XlsxHeaderFooter {
  odd: XlsxHeaderFooterPair;
  even?: XlsxHeaderFooterPair;
  first?: XlsxHeaderFooterPair;
  /** Inches from the top and bottom edge of the paper. */
  headerMargin: number;
  footerMargin: number;
  scaleWithDoc: boolean;
  /** Defaults to true: use the worksheet's saved side margins instead of the normal inset. */
  alignWithMargins?: boolean;
  pictures?: ReadonlyMap<string, XlsxHeaderPicture>;
  /** The workbook theme colors in spreadsheet index order, for `&K` theme codes. */
  themeSlots?: readonly string[];
}

/** What the codes of one printed page stand for. */
export interface XlsxPageNumbering {
  page: number;
  total: number;
  /** The first page of its sheet, which `differentFirst` treats on its own. */
  first: boolean;
  sheetName: string;
  fileName: string;
}

const isOn = (value: string | null | undefined) => /^(?:1|true)$/i.test(value ?? "");

function inches(header: string | undefined, name: string, fallback: number): number {
  const value = Number.parseFloat(getXmlAttr(header ?? "", name) ?? "");
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
}

export function readXlsxHeaderFooter(sheetXml: string): XlsxHeaderFooter | undefined {
  if (!sheetXml.includes("headerFooter")) return undefined;
  const block = matchTagBlocks(sheetXml, "headerFooter")[0];
  if (!block) return undefined;
  const text = (tag: string) => {
    const body = matchTagBlocks(block.body, tag)[0]?.body;
    return body ? decodeXmlTextWithCdata(body) : "";
  };
  const pair = (kind: string): XlsxHeaderFooterPair => {
    const header = text(`${kind}Header`);
    const footer = text(`${kind}Footer`);
    return { ...(header ? { header } : {}), ...(footer ? { footer } : {}) };
  };
  const odd = pair("odd");
  const even = isOn(getXmlAttr(block.header, "differentOddEven")) ? pair("even") : undefined;
  const first = isOn(getXmlAttr(block.header, "differentFirst")) ? pair("first") : undefined;
  const written = (code = "") => code.replace(/&[LCR]/g, "").trim() !== "";
  if (![odd, even, first].some((part) => written(part?.header) || written(part?.footer))) {
    return undefined;
  }
  const margins = matchTagBlocks(sheetXml, "pageMargins")[0]?.header;
  return {
    odd,
    ...(even ? { even } : {}),
    ...(first ? { first } : {}),
    headerMargin: inches(margins, "header", 0.3),
    footerMargin: inches(margins, "footer", 0.3),
    scaleWithDoc: !/^(?:0|false)$/i.test(getXmlAttr(block.header, "scaleWithDoc") ?? ""),
    alignWithMargins: !/^(?:0|false)$/i.test(getXmlAttr(block.header, "alignWithMargins") ?? ""),
  };
}

interface Style {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  doubleUnderline: boolean;
  strike: boolean;
  size: number;
  color: string;
  family?: string;
}

interface Segment extends Style {
  text: string;
  picture?: true;
}

export type XlsxHeaderSections = Record<"left" | "center" | "right", Segment[][]>;

const PLAIN: Style = {
  bold: false,
  italic: false,
  underline: false,
  doubleUnderline: false,
  strike: false,
  size: 11,
  color: "#000000",
};
const SECTIONS = new Map<string, keyof XlsxHeaderSections>([
  ["L", "left"],
  ["C", "center"],
  ["R", "right"],
]);
const TOGGLES = new Map<string, "bold" | "italic" | "underline" | "doubleUnderline" | "strike">([
  ["B", "bold"],
  ["I", "italic"],
  ["U", "underline"],
  ["E", "doubleUnderline"],
  ["S", "strike"],
]);
/** `&"font,style"`, a color, a size, a page number with an offset, or one letter. */
const CODE = /&(?:"([^"]*)"|K([0-9A-Fa-f]{6}|\d\d[+-]\d{3})|(\d+)|P([+-])(\d+)|([\s\S]))/y;

function fieldText(letter: string, numbering: XlsxPageNumbering, now: Date): string {
  if (letter === "P") return String(numbering.page);
  if (letter === "N") return String(numbering.total);
  if (letter === "A") return numbering.sheetName;
  if (letter === "F") return numbering.fileName;
  if (letter === "D") return now.toLocaleDateString();
  if (letter === "T") return now.toLocaleTimeString();
  return letter === "&" ? "&" : "";
}

/** `&KRRGGBB`, or `&KTT±NNN`: a theme color by index, lightened or darkened by NNN percent. */
function codeColor(code: string, themeSlots: readonly string[]): string {
  if (/^[0-9a-f]{6}$/i.test(code)) return `#${code}`;
  const base = themeSlots[Number(code.slice(0, 2))];
  return base ? applyTint(base, Number(code.slice(2)) / 100) : PLAIN.color;
}

/** `&"Arial,Bold Italic"`: a dash keeps the font, and the style replaces bold and italic. */
function fontStyle(spec: string, style: Style): Style {
  const [family = "", face = ""] = spec.split(",");
  return {
    ...style,
    ...(family && family !== "-" ? { family } : {}),
    ...(face ? { bold: /bold|굵/i.test(face), italic: /italic|기울/i.test(face) } : {}),
  };
}

/** Splits header or footer codes into the lines of their three sections. */
export function parseXlsxHeaderCodes(
  code: string,
  numbering: XlsxPageNumbering,
  now = new Date(),
  themeSlots: readonly string[] = [],
): XlsxHeaderSections {
  const sections: XlsxHeaderSections = { left: [[]], center: [[]], right: [[]] };
  let section: keyof XlsxHeaderSections = "center";
  let style = PLAIN;
  const write = (text: string) => {
    text.split(/\r\n|\r|\n/).forEach((part, i) => {
      if (i > 0) sections[section].push([]);
      if (part) sections[section].at(-1)?.push({ ...style, text: part });
    });
  };
  const apply = (match: RegExpExecArray) => {
    const [, font, color, size, sign, offset, letter = ""] = match;
    if (font !== undefined) style = fontStyle(font, style);
    else if (color !== undefined) style = { ...style, color: codeColor(color, themeSlots) };
    else if (size !== undefined) style = { ...style, size: Math.min(409, Number(size) || 11) };
    else if (sign) write(String(numbering.page + (sign === "+" ? 1 : -1) * Number(offset)));
    else applyLetter(letter);
  };
  const applyLetter = (letter: string) => {
    const next = SECTIONS.get(letter);
    const toggle = TOGGLES.get(letter);
    if (next) {
      section = next;
      style = PLAIN;
    } else if (toggle) style = { ...style, [toggle]: !style[toggle] };
    else if (letter === "G") sections[section].at(-1)?.push({ ...style, text: "", picture: true });
    else write(fieldText(letter, numbering, now));
  };
  let at = 0;
  while (at < code.length) {
    CODE.lastIndex = at;
    const match = CODE.exec(code);
    if (match) {
      apply(match);
      at = CODE.lastIndex;
      continue;
    }
    const next = code.indexOf("&", at + 1);
    const end = next < 0 ? code.length : next;
    write(code.slice(at, end));
    at = end;
  }
  return sections;
}

type PageKind = "odd" | "even" | "first";
export function headerFooterKind(saved: XlsxHeaderFooter, numbering: XlsxPageNumbering): PageKind {
  if (saved.first && numbering.first) return "first";
  return saved.even && numbering.page % 2 === 0 ? "even" : "odd";
}

export function headerFooterPair(
  saved: XlsxHeaderFooter,
  numbering: XlsxPageNumbering,
): XlsxHeaderFooterPair {
  return saved[headerFooterKind(saved, numbering)] ?? saved.odd;
}

export function headerFooterPictureKey(
  section: keyof XlsxHeaderSections,
  side: keyof XlsxHeaderFooterPair,
  kind: PageKind,
): string {
  const edge = section === "left" ? "L" : section === "right" ? "R" : "C";
  return `${edge}${side === "header" ? "H" : "F"}${kind === "odd" ? "" : kind.toUpperCase()}`;
}

const EMPTY_NUMBERING: XlsxPageNumbering = {
  page: 1,
  total: 1,
  first: true,
  sheetName: "",
  fileName: "",
};
export function hasMissingHeaderPictures(saved: XlsxHeaderFooter): boolean {
  for (const kind of ["odd", "even", "first"] as const) {
    for (const side of ["header", "footer"] as const) {
      const code = saved[kind]?.[side];
      if (!code?.includes("&G")) continue;
      const sections = parseXlsxHeaderCodes(code, EMPTY_NUMBERING);
      for (const section of ["left", "center", "right"] as const) {
        if (
          !saved.pictures?.has(headerFooterPictureKey(section, side, kind)) &&
          sections[section].some((line) => line.some((segment) => segment.picture))
        )
          return true;
      }
    }
  }
  return false;
}
