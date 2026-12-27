/** Month and weekday names in the language a `[$-412]` or `[$-ko-KR]` prefix asks for (#2786). */
export interface DateNames {
  monthLong: string[];
  monthShort: string[];
  dayLong: string[];
  dayShort: string[];
  /** Names for `aaa`, which only East Asian formats define. */
  dayNarrow: string[] | null;
}

/** Windows language ids whose names differ from the default region of their primary language. */
const LOCALE_BY_LCID: Readonly<Record<number, string>> = {
  1028: "zh-TW",
  3076: "zh-HK",
  5124: "zh-TW",
  2070: "pt-PT",
  3079: "de-AT",
  1050: "hr",
  4122: "hr",
  5146: "bs",
  2074: "sr-Latn",
  6170: "sr-Latn",
  9242: "sr-Latn",
  2068: "nn",
};

/** Language tags by primary language id, the low ten bits of a Windows language id. */
const LANGUAGE_BY_PRIMARY_ID: Readonly<Record<number, string>> = {
  1: "ar",
  2: "bg",
  3: "ca",
  4: "zh-CN",
  5: "cs",
  6: "da",
  7: "de",
  8: "el",
  10: "es",
  11: "fi",
  12: "fr",
  13: "he",
  14: "hu",
  15: "is",
  16: "it",
  17: "ja",
  18: "ko",
  19: "nl",
  20: "nb",
  21: "pl",
  22: "pt-BR",
  24: "ro",
  25: "ru",
  26: "sr",
  27: "sk",
  29: "sv",
  30: "th",
  31: "tr",
  33: "id",
  34: "uk",
  36: "sl",
  37: "et",
  38: "lv",
  39: "lt",
  41: "fa",
  42: "vi",
  45: "eu",
  57: "hi",
  62: "ms",
  86: "gl",
};

/** `[$-FC19]` is `[$-419]` with month names declined to follow a day number. */
const DECLINED_LCID_FLAG = 0xfc00;

function supportedLocale(tag: string): string | null {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([tag])[0] ?? null;
  } catch {
    return null;
  }
}

function readLocale(code: string): { locale: string; declined: boolean } | null {
  const tag = /\[\$[^\]-]*-([^\],]+)[^\]]*\]/.exec(code)?.[1];
  if (!tag) return null;
  if (!/^[0-9a-f]{3,8}$/i.test(tag)) {
    const locale = supportedLocale(tag);
    return locale ? { locale, declined: false } : null;
  }
  // The upper bits choose a calendar and digit shapes, not the language.
  const lcid = Number.parseInt(tag, 16) & 0xffff;
  const language = LOCALE_BY_LCID[lcid] ?? LANGUAGE_BY_PRIMARY_ID[lcid & 0x3ff];
  const locale = language ? supportedLocale(language) : null;
  return locale ? { locale, declined: (lcid & DECLINED_LCID_FLAG) === DECLINED_LCID_FLAG } : null;
}

function buildNames(locale: string, declined: boolean): DateNames {
  const names = (
    part: "month" | "weekday",
    options: Intl.DateTimeFormatOptions,
    dates: number[],
  ): string[] => {
    const formatter = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: "UTC",
      calendar: "gregory",
      numberingSystem: "latn",
    });
    if (!options.day) return dates.map((date) => formatter.format(date));
    return dates.map((date) => {
      const parts = formatter.formatToParts(date);
      return parts.find((p) => p.type === part)?.value ?? "";
    });
  };
  const months = Array.from({ length: 12 }, (_, i) => Date.UTC(2023, i, 1));
  // January 1, 2023 is a Sunday.
  const days = Array.from({ length: 7 }, (_, i) => Date.UTC(2023, 0, i + 1));
  const day = declined ? ({ day: "numeric" } as const) : {};
  return {
    monthLong: names("month", { month: "long", ...day }, months),
    monthShort: names("month", { month: "short", ...day }, months),
    dayLong: names("weekday", { weekday: "long" }, days),
    dayShort: names("weekday", { weekday: "short" }, days),
    dayNarrow: /^(?:ja|zh)\b/.test(locale) ? names("weekday", { weekday: "narrow" }, days) : null,
  };
}

const cache = new Map<string, DateNames>();

/** Returns `null` for English and for prefixes without a known language, which use English names. */
export function resolveDateNames(code: string): DateNames | null {
  const request = readLocale(code);
  if (!request || /^en\b/i.test(request.locale)) return null;
  const key = `${request.locale}|${request.declined}`;
  let names = cache.get(key);
  if (!names) {
    names = buildNames(request.locale, request.declined);
    cache.set(key, names);
  }
  return names;
}
