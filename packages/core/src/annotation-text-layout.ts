import { graphemes } from "./graphemes.js";
import { helveticaWidth1000 } from "./pdf-helvetica-width.js";

function advance(cluster: string) {
  const code = cluster.charCodeAt(0);
  return cluster.length === 1 && code < 127 ? helveticaWidth1000(code) : 1000;
}

function wrap(paragraph: string, limit: number, lines: string[]) {
  let line = "";
  let width = 0;
  let spaces = "";
  const spaceWidth = helveticaWidth1000(32);
  for (const [word] of paragraph.matchAll(/ +|[^ ]+/g)) {
    if (word.startsWith(" ")) {
      spaces = word;
      continue;
    }
    let wordWidth = 0;
    for (const cluster of graphemes(word)) wordWidth += advance(cluster);
    if (line && width + spaces.length * spaceWidth + wordWidth > limit) {
      lines.push(line);
      line = "";
      width = 0;
      spaces = "";
    }
    // Keep indentation on explicit lines. Drop separators at soft breaks.
    for (const part of [spaces, word]) {
      for (const cluster of graphemes(part)) {
        const next = advance(cluster);
        if (line && width + next > limit) {
          lines.push(line);
          line = "";
          width = 0;
        }
        line += cluster;
        width += next;
      }
    }
    spaces = "";
  }
  lines.push(line);
}

/** Shared by the overlay and flattened PDF. Measurements are in display points,
 * independent of zoom. Reserve one em for each non-ASCII grapheme. */
export function layoutFreeText(text: string, width: number, fontSize: number) {
  const size = Math.max(6, Math.min(72, fontSize || 13));
  const insetX = 5;
  const insetY = 3;
  const lines: string[] = [];
  const limit = Math.max(0, Math.round(((width - 2 * insetX) * 1000) / size));
  for (const paragraph of text.replaceAll("\t", "    ").split(/\r\n?|[\n\u2028\u2029]/)) {
    wrap(paragraph, limit, lines);
  }
  const lineHeight = size * 1.25;
  // In a 1.25 em box, the browser's Helvetica baseline sits slightly
  // above 1 em. Preserve the full em for lines using the Unicode fallback.
  const baselines = lines.map(
    (line, i) => insetY + lineHeight * i + size * (/^[\x20-\x7e]*$/.test(line) ? 0.93 : 1),
  );
  return { lines, size, lineHeight, insetX, insetY, baselines };
}
