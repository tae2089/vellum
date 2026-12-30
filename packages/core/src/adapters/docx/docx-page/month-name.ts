import type { DocxBlock, DocxParagraph, DocxRunStyle } from "../docx-types.js";

/** A run that holds `w:monthLong`; the value is the run's own `w:lang`, or empty (#3419). */
export type MonthStyle = DocxRunStyle & { monthName?: string };

/** The `w:lang` a run states, preferring non-English `w:eastAsia` when `w:val` is absent or English. */
export const runLanguage = (runBody: string): string => {
  const tag = /<w:lang\b[^>]*>/.exec(runBody)?.[0];
  if (!tag) return "";
  const val = /\bw:val="([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)"/.exec(tag)?.[1] ?? "";
  const eastAsia = /\bw:eastAsia="([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)"/.exec(tag)?.[1] ?? "";
  if (val && !val.toLowerCase().startsWith("en")) return val;
  if (eastAsia && !eastAsia.toLowerCase().startsWith("en")) return eastAsia;
  return val || eastAsia;
};

const ENGLISH_MONTHS = Array.from({ length: 12 }, (_, month) =>
  new Date(2026, month, 1).toLocaleString("en-US", { month: "long" }),
);

const ENGLISH_MONTH_PATTERN = new RegExp(`\\b(${ENGLISH_MONTHS.join("|")})\\b`, "g");

function localizedMonthMap(language: string): Map<string, string> {
  const map = new Map<string, string>();
  for (let month = 0; month < 12; month++) {
    const en = ENGLISH_MONTHS[month];
    if (en) {
      map.set(en, new Date(2026, month, 1).toLocaleString(language, { month: "long" }));
    }
  }
  return map;
}

/** The language the letters of a text give away; English and other Latin text give none. */
function scriptLanguage(text: string): string | undefined {
  if (/[\uac00-\ud7a3]/.test(text)) return "ko-KR";
  if (/[\u3040-\u30ff]/.test(text)) return "ja-JP";
  return /[\u4e00-\u9fff]/.test(text) ? "zh-CN" : undefined;
}

const textOf = (paragraph: DocxParagraph) => paragraph.runs.map((run) => run.text).join("");

function paragraphsOf(blocks: readonly DocxBlock[]): DocxParagraph[] {
  return blocks.flatMap((block) => {
    if (block.kind === "paragraph") return [block];
    if (block.kind !== "table") return [];
    return block.rows
      .flat()
      .flatMap((cell) => [
        ...cell.paragraphs,
        ...paragraphsOf((cell.nestedTables ?? []).map((nested) => nested.table)),
      ]);
  });
}

/**
 * Names the month of each `w:monthLong` (all 12 months via `Intl`) in the language of its run,
 * else in that of the text around it, as Word does with the document language. Safe to call again.
 */
export function localizeMonths(blocks: readonly DocxBlock[], _today = new Date()): void {
  const paragraphs = paragraphsOf(blocks);
  const flagged = paragraphs.filter((p) => p.runs.some((r) => "monthName" in r.style));
  if (!flagged.length) return;
  const document = scriptLanguage(paragraphs.map(textOf).join(""));
  const monthCaches = new Map<string, Map<string, string>>();
  for (const paragraph of flagged) {
    const around = scriptLanguage(textOf(paragraph)) ?? document;
    for (const run of paragraph.runs) {
      const stated = (run.style as MonthStyle).monthName;
      if (stated === undefined) continue;
      const language =
        stated && !stated.toLowerCase().startsWith("en") ? stated : (around ?? stated) || "en-US";
      let localized = monthCaches.get(language);
      if (!localized) {
        localized = localizedMonthMap(language);
        monthCaches.set(language, localized);
      }
      run.text = run.text.replace(ENGLISH_MONTH_PATTERN, (match) => localized.get(match) ?? match);
    }
  }
}
