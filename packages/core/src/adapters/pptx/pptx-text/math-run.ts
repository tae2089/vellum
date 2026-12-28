import { mathBox } from "../../office-math/box.js";
import { hasFraction, items, type MathItem } from "../../office-math/items.js";
import { parseOmmlMath } from "../../office-omml.js";
import { matchBalancedTags } from "../../office-xml-balance.js";

/** A run whose text is a formula written on one line, with its stacked form for painting (#3406). */
export interface MathCarrier {
  math?: MathItem[];
  fontSize: number;
}

export const mathOf = (run: object): MathItem[] | undefined => (run as MathCarrier).math;

/** The stacked form of the formulas in `xml`; undefined when none of them has a fraction. */
export function pptxMathItems(xml: string): MathItem[] | undefined {
  const formulas = matchBalancedTags(xml, ["m:oMath"]).map((match) => parseOmmlMath(match.full));
  if (!formulas.some(hasFraction)) return undefined;
  return formulas.flatMap((nodes, i) => [...(i ? [" "] : []), ...items(nodes)]);
}

/**
 * How far the numerator rises above a usual line of `lineSize`, and the height the line then
 * needs; both are zero without a formula.
 */
export function mathLineRoom(runs: readonly MathCarrier[], lineSize: number) {
  let rise = 0;
  let descent = 0;
  for (const run of runs) {
    if (!run.math) continue;
    // Heights do not depend on widths, so none are measured.
    const box = mathBox(run.math, run.fontSize, () => 0);
    rise = Math.max(rise, box.ascent - lineSize * 0.85);
    descent = Math.max(descent, box.descent);
  }
  return { rise, height: descent ? rise + lineSize + descent : 0 };
}
