// East Asian vertical presentation forms; used only while painting, never stored in run text.
const FORMS = new Map([
  ["、", "︑"],
  ["。", "︒"],
  ["，", "︐"],
  ["：", "︓"],
  ["；", "︔"],
  ["！", "︕"],
  ["？", "︖"],
  ["「", "﹁"],
  ["」", "﹂"],
  ["『", "﹃"],
  ["』", "﹄"],
  ["〔", "︹"],
  ["〕", "︺"],
  ["【", "︻"],
  ["】", "︼"],
  ["《", "︽"],
  ["》", "︾"],
  ["〈", "︿"],
  ["〉", "﹀"],
  ["（", "︵"],
  ["）", "︶"],
  ["［", "﹇"],
  ["］", "﹈"],
  ["｛", "︷"],
  ["｝", "︸"],
  ["…", "︙"],
]);

export const VERTICAL_PUNCTUATION_RE = new RegExp(`[${[...FORMS.keys()].join("")}]`, "u");

export function verticalPunctuation(glyph: string): string {
  return FORMS.get(glyph) ?? glyph;
}
