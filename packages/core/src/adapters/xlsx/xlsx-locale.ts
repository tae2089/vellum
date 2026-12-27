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

export function dbNumber(section: string, text: string) {
  return /\[DBNum1\]/i.test(section) ? text.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, ideographs) : text;
}

export function normalizeLocaleMask(section: string) {
  if (!/\[DBNum1\]/i.test(section)) return section;
  const result = section.replace(/G\/標準/i, "General");
  return /^(?:\[[^\]]+\])+$/i.test(result) ? `${result}General` : result;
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
