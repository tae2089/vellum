import { findFormatToken } from "./xlsx-numfmt-special.js";

const digits = "〇一二三四五六七八九";
const units = ["", "万", "億", "兆", "京", "垓"];

function groupText(value: string) {
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const d = Number(value[i]);
    const pos = value.length - i - 1;
    if (!d) continue;
    if (d !== 1 || pos === 0) result += digits[d];
    result += ["", "十", "百", "千"][pos];
  }
  return result;
}

function ideographs(raw: string) {
  const [integer, fraction] = raw.replaceAll(",", "").split(".");
  if (integer.length > units.length * 4) return raw;
  let result = "";
  for (let end = integer.length, i = 0; end > 0; end -= 4, i++) {
    const group = groupText(integer.slice(Math.max(0, end - 4), end));
    if (group) result = group + units[i] + result;
  }
  return (
    (result || digits[0]) +
    (fraction ? `.${Array.from(fraction, (d) => digits[Number(d)]).join("")}` : "")
  );
}

export function hasDbNum1(section: string): boolean {
  return (
    section.includes("[") &&
    findFormatToken(
      section,
      (start, end) => section.slice(start, end).toLowerCase() === "[dbnum1]",
    ) >= 0
  );
}

export function dbNumber(text: string): string {
  return text.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, ideographs);
}

const unchanged = (text: string) => text;
export const numberTextFormatter = (dbNum1: boolean) => (dbNum1 ? dbNumber : unchanged);

export function normalizeNumberLocale(section: string) {
  const dbNum1 = hasDbNum1(section);
  if (!dbNum1) return { section, dbNum1 };
  const general = findFormatToken(section, (start) =>
    /^g\/標準/i.test(section.slice(start, start + 4)),
  );
  const result =
    general < 0 ? section : `${section.slice(0, general)}General${section.slice(general + 4)}`;
  return {
    section: /^(?:\[[^\]]+\])+$/.test(result) ? `${result}General` : result,
    dbNum1,
  };
}

const calendars = new Map<string, Intl.DateTimeFormat>();
export function eraToken(token: string, date: Date, japanese: boolean) {
  if (!japanese || !Number.isFinite(date.getTime()))
    return token.startsWith("e") ? String(date.getUTCFullYear()) : "";
  const era = token === "g" ? "narrow" : "long";
  let formatter = calendars.get(era);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("ja-JP-u-ca-japanese", {
      era,
      year: "numeric",
      timeZone: "UTC",
    });
    calendars.set(era, formatter);
  }
  const parts = formatter.formatToParts(date);
  if (token.startsWith("e")) {
    const year = parts.find((p) => p.type === "year")?.value ?? "";
    return (year === "元" ? "1" : year).padStart(token.length, "0");
  }
  const name = parts.find((p) => p.type === "era")?.value ?? "";
  return token === "gg" ? name.slice(0, 1) : name;
}
