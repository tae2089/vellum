import { dateElementText } from "../adapters/docx/docx-page/body-fields.js";
import { displayFieldText, overstrikeStyle } from "../adapters/docx/docx-page/display-field.js";
import type { MonthStyle } from "../adapters/docx/docx-page/month-name.js";
import { symbolFallback, symbolText } from "../adapters/docx/docx-page/symbol-fonts.js";
import type { DocxRun } from "../adapters/docx/docx-types.js";

/**
 * The Rust parser marks what needs the tables of the renderers as `U+0001 kind value U+0002`;
 * XML allows neither character, so a document cannot hold one itself.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the marks are control characters on purpose
const TOKEN = /\u0001([a-z=])([^\u0002]*)\u0002/g;
const LEADERS = ["dot", "hyphen", "underscore", "heavy", "middleDot"] as const;

function symbol(value: string): string {
  const cut = value.indexOf("|");
  const code = Number.parseInt(value.slice(0, cut), 16);
  if (!(code > 0 && code <= 0x10ffff)) return "";
  // Without a font name, codes in the private use area are read as Wingdings.
  const font = value.slice(cut + 1) || (code >= 0xf000 && code <= 0xf0ff ? "Wingdings" : "");
  return symbolFallback(font, code) ?? String.fromCodePoint(code);
}

function positionTab(value: string): DocxRun["positionTab"] {
  const [align, indent, leader] = value.split("|");
  return {
    align: align === "right" || align === "center" ? align : "left",
    indent: indent === "true",
    leader: LEADERS.find((known) => known === leader) ?? "none",
  };
}

/** Writes out the marks of a run, and the characters of symbol fonts in Unicode (#2508). */
export function hydrateDocxRun(run: DocxRun): void {
  if (run.text.includes("\u0001")) {
    run.text = run.text.replace(TOKEN, (_, kind: string, value: string) => {
      if (kind === "s") return symbol(value);
      if (kind === "d") return dateElementText(value) ?? "";
      if (kind === "m") {
        run.style = { ...run.style, monthName: value } as MonthStyle;
        return dateElementText("monthLong") ?? "";
      }
      if (kind === "t") {
        run.positionTab = positionTab(value);
        return "\t";
      }
      run.style = overstrikeStyle(value, run.style);
      return displayFieldText(value);
    });
  }
  const shown = symbolText(run.style.fontFamily ?? "", run.text);
  if (shown === undefined) return;
  run.text = shown;
  run.style = { ...run.style, fontFamily: "sans-serif" };
}
