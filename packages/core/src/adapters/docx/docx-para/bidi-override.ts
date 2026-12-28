import { visitOfficeTags } from "../../office-xml-balance.js";
import type { DocxRunStyle } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";
import { getXmlAttr } from "../docx-xml.js";

type Override = NonNullable<DocxRunStyle["directionOverride"]>;
const ATTR = "vellum-bdo";

/** Record ancestry before link parsing slices off the enclosing XML ranges. */
export function markBidiOverrideRuns(xml: string): string {
  if (!/<w:bdo\b/.test(xml)) return xml;
  const scopes: Array<Override | undefined> = [];
  const pieces: string[] = [];
  let cursor = 0;
  visitOfficeTags(xml, (tag, attrs, start, closing, selfClosing) => {
    if (tag === "w:bdo") {
      if (closing) scopes.pop();
      else if (!selfClosing) {
        const direction = getXmlAttr(attrs, "w:val");
        scopes.push(
          direction === "rtl" || direction === "ltr" ? { direction, group: start } : scopes.at(-1),
        );
      }
      return;
    }
    const scope = scopes.at(-1);
    if (!scope || tag !== "w:r" || closing) return;
    const afterName = start + "<w:r".length;
    pieces.push(xml.slice(cursor, afterName), ` ${ATTR}="${scope.direction}:${scope.group}"`);
    cursor = afterName;
  });
  return pieces.length ? pieces.join("") + xml.slice(cursor) : xml;
}

export function readBidiOverride(attrs: string): Override | undefined {
  const value = getXmlAttr(attrs, ATTR);
  const match = /^(rtl|ltr):(\d+)$/.exec(value ?? "");
  if (!match) return undefined;
  return { direction: match[1] === "rtl" ? "rtl" : "ltr", group: Number(match[2]) };
}

export function canvasBidiOverride(text: string, override?: Override): string {
  if (!override || !text) return text;
  return `${override.direction === "rtl" ? "\u202e" : "\u202d"}${text}\u202c`;
}

export function positionDirectionalRuns(
  runs: PositionedRun[],
  width: number,
  paragraphBidi?: boolean,
): PositionedRun[] {
  if (!paragraphBidi && !runs.some((run) => run.style.directionOverride)) return runs;
  const visual = paragraphBidi
    ? runs.map((run) => ({ ...run, x: width - run.x - run.width }))
    : runs.slice();
  let start = 0;
  while (start < runs.length) {
    const run = runs[start];
    const scope = run?.style.directionOverride;
    if (!scope) {
      start++;
      continue;
    }
    let end = start + 1;
    while (runs[end]?.style.directionOverride?.group === scope.group) end++;
    if ((scope.direction === "rtl") !== Boolean(paragraphBidi)) mirrorGroup(visual, start, end);
    start = end;
  }
  return visual;
}

function mirrorGroup(runs: PositionedRun[], start: number, end: number): void {
  const first = runs[start];
  const last = runs[end - 1];
  if (!first || !last || first === last) return;
  const left = Math.min(first.x, last.x);
  const right = Math.max(first.x + first.width, last.x + last.width);
  for (let i = start; i < end; i++) {
    const run = runs[i];
    if (run) runs[i] = { ...run, x: left + right - run.x - run.width };
  }
}
