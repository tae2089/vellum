import type { DocxBlock, DocxParagraph, DocxRunStyle } from "../docx-types.js";

/** A run that holds `w:monthLong`; the value is the run's own `w:lang`, or empty (#3419). */
export type MonthStyle = DocxRunStyle & { monthName?: string };

/** The `w:lang` a run states for its Latin text. */
export const runLanguage = (runBody: string): string =>
  /<w:lang\b[^>]*\bw:val="([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)"/.exec(runBody)?.[1] ?? "";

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
 * Names the month of each `w:monthLong` in the language of its run, else in that of the text
 * around it, as Word does with the document language. Safe to call again.
 */
export function localizeMonths(blocks: readonly DocxBlock[], today = new Date()): void {
  const paragraphs = paragraphsOf(blocks);
  const flagged = paragraphs.filter((p) => p.runs.some((r) => "monthName" in r.style));
  if (!flagged.length) return;
  const english = today.toLocaleString("en-US", { month: "long" });
  const document = scriptLanguage(paragraphs.map(textOf).join(""));
  for (const paragraph of flagged) {
    const around = scriptLanguage(textOf(paragraph)) ?? document;
    for (const run of paragraph.runs) {
      const stated = (run.style as MonthStyle).monthName;
      if (stated === undefined) continue;
      const language = stated && !stated.startsWith("en") ? stated : (around ?? "en-US");
      run.text = run.text.replace(english, today.toLocaleString(language, { month: "long" }));
    }
  }
}
