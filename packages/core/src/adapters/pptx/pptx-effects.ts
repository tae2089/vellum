import { matchBalancedTags } from "../office-xml-balance.js";

const effects = ["a:outerShdw", "a:innerShdw", "a:glow", "a:reflection", "a:softEdge"];
export function hasUnsupportedEffects(xml: string) {
  if (!xml.includes("a:effectLst")) return false;
  return matchBalancedTags(xml, ["a:effectLst"]).some(
    (list) => matchBalancedTags(list.body, effects).length > 0,
  );
}

const ancestorEffects = new WeakMap<object, boolean>();
export function hasAncestorEffects(part: { xml?: string | null }) {
  const result = ancestorEffects.get(part) ?? hasUnsupportedEffects(part.xml ?? "");
  ancestorEffects.set(part, result);
  return result;
}
