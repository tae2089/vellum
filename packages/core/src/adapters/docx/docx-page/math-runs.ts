import { formatOmmlToPlainText, parseOmmlMath } from "../../office-omml.js";

// biome-ignore-start lint/style/useNamingConvention: the keys are the letters being mapped
const DOUBLE_STRUCK: Record<string, string> = {
  C: "ℂ",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
};
// biome-ignore-end lint/style/useNamingConvention: the keys are the letters being mapped

function doubleStruck(char: string): string {
  if (DOUBLE_STRUCK[char]) return DOUBLE_STRUCK[char];
  const code = char.charCodeAt(0);
  if (char >= "A" && char <= "Z") return String.fromCodePoint(0x1d538 + code - 65);
  if (char >= "a" && char <= "z") return String.fromCodePoint(0x1d552 + code - 97);
  return char >= "0" && char <= "9" ? String.fromCodePoint(0x1d7d8 + code - 48) : char;
}

/** The `w:rPr` that shows one math run: its own, upright or bold as `m:sty`/`m:nor` say. */
function runProperties(run: string): string {
  const own = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "";
  const style = /<m:sty\b[^>]*m:val="(\w+)"/.exec(run)?.[1];
  const upright = /<m:nor\b/.test(run) || style === "p" || style === "b";
  const bold = style === "b" || style === "bi";
  return `${own}${upright ? "" : "<w:i/>"}${bold ? "<w:b/>" : ""}`;
}

/** Cuts the linear formula where each math run's text starts. */
function segments(text: string, runs: { text: string; rPr: string }[]) {
  const starts: { at: number; rPr: string }[] = [];
  let cursor = 0;
  for (const run of runs) {
    const at = run.text ? text.indexOf(run.text, cursor) : -1;
    if (at < 0) continue;
    cursor = at + run.text.length;
    if (starts.at(-1)?.rPr !== run.rPr) starts.push({ at, rPr: run.rPr });
  }
  return starts.map((start, i) => ({
    rPr: start.rPr,
    // Brackets and operators belong to the run before them, leading ones to the first.
    text: text.slice(i ? start.at : 0, starts[i + 1]?.at),
  }));
}

function formula(math: string): string {
  const runs: { text: string; rPr: string }[] = [];
  const prepared = math.replace(/<m:r>[\s\S]*?<\/m:r>/g, (run) => {
    const struck = /<m:scr\b[^>]*m:val="double-struck"/.test(run);
    return run.replace(/(<m:t\b[^>]*>)([^<]*)(<\/m:t>)/, (_, open, value: string, close) => {
      const text = struck ? Array.from(value, doubleStruck).join("") : value;
      runs.push({ text, rPr: runProperties(run) });
      return `${open}${text}${close}`;
    });
  });
  const linear = formatOmmlToPlainText(parseOmmlMath(prepared)).trim();
  return segments(linear, runs)
    .map(
      ({ rPr, text }) =>
        `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</w:t></w:r>`,
    )
    .join("");
}

/** Math with its own colors, sizes or letter styles becomes ordinary formatted runs (#2651). */
export function styleMathRuns(xml: string): string {
  return xml.replace(/<m:oMath(?:\s[^>]*)?>[\s\S]*?<\/m:oMath>/g, (math) =>
    /<(?:w:color|w:sz|m:nor|m:scr|m:sty)\b/.test(math) ? formula(math) || math : math,
  );
}
