import { type ElementPart, PartType } from "lit/directive.js";
import { getDirectiveClass, isTemplateResult } from "lit/directive-helpers.js";
import { elementStyle } from "../src/styles/element-style.js";

const StyleDirective = getDirectiveClass(elementStyle({}));

/** Exercise the CSSOM writes of a Lit element binding without a browser. */
export function styleTarget() {
  if (!StyleDirective) throw new Error("Missing element style directive");
  const directive = new StyleDirective({ type: PartType.ELEMENT });
  const values = new Map<string, string>();
  const style = {
    setProperty: (name: string, value: string) => values.set(name, value),
    removeProperty: (name: string) => values.delete(name),
  };
  const part = { type: PartType.ELEMENT, element: { style } } as unknown as ElementPart;
  return {
    style,
    update(result: unknown) {
      directive.update(part, (result as { values: unknown[] }).values);
      return Object.fromEntries(values);
    },
  };
}

export function renderedStyles(value: unknown): Record<string, string>[] {
  if (Array.isArray(value)) return value.flatMap(renderedStyles);
  if (isTemplateResult(value)) return value.values.flatMap(renderedStyles);
  if (!value || typeof value !== "object" || getDirectiveClass(value) !== StyleDirective) return [];
  return [styleTarget().update(value)];
}
