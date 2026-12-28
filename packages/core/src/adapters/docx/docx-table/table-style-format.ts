import type { DocxStyleDef } from "./style-def.js";
import type { DocxTableStyleFormat } from "./style-types.js";

export const TABLE_STYLE_FORMAT_KEYS = [
  "fontFamily",
  "eastAsiaFontFamily",
  "underline",
  "underlineStyle",
  "underlineColor",
  "caps",
  "smallCaps",
  "strike",
  "doubleStrike",
  "indentLeft",
  "indentRight",
  "firstLineIndent",
] as const satisfies ReadonlyArray<keyof DocxTableStyleFormat>;

/** Only the settings above that `props` states. */
export function tableStyleFormat(props: Partial<DocxStyleDef>): DocxTableStyleFormat {
  return Object.fromEntries(
    TABLE_STYLE_FORMAT_KEYS.filter((key) => props[key] !== undefined).map((key) => [
      key,
      props[key],
    ]),
  );
}
