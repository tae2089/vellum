import type {
  DocxAlign,
  DocxBorderEdge,
  DocxLineSpacing,
  DocxRunStyle,
  DocxTabStop,
} from "../docx-types.js";
import type { AutoSpaceFlags } from "./flow-flags.js";
import type { ParagraphBorderPatch } from "./paragraph-box.js";
import type { DocxRelativeParaProps } from "./relative-style-props.js";
import type { DocxRunEffects } from "./run-effects.js";
import type { ShadingPattern } from "./shading-pattern-props.js";

export interface DocxStyleDef extends DocxRunEffects, AutoSpaceFlags, DocxRelativeParaProps {
  textAlignment?: "top" | "center" | "bottom" | "baseline" | "auto";
  headingLevel: number | null;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  underlineStyle?: string;
  underlineColor?: string;
  strike?: boolean;
  doubleStrike?: boolean;
  highlight?: string;
  shading?: string;
  emphasisMark?: string;
  outline?: boolean;
  emboss?: boolean;
  imprint?: boolean;
  shadow?: boolean;
  charSpacingPt?: number;
  kernFromPt?: number;
  charScalePct?: number;
  positionPt?: number;
  /** `null` removes an inherited border. */
  textBorder?: DocxBorderEdge | null;
  color?: string;
  colorSource?: DocxRunStyle["colorSource"];
  fontFamily?: string;
  eastAsiaFontFamily?: string;
  vertAlign?: "superscript" | "subscript";
  caps?: boolean;
  smallCaps?: boolean;
  align?: DocxAlign;
  indentLeft?: number;
  indentRight?: number;
  firstLineIndent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  lineSpacing?: DocxLineSpacing;
  pageBreakBefore?: boolean;
  wordWrap?: boolean;
  widowControl?: boolean;
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  suppressLineNumbers?: boolean;
  tabs?: DocxTabStop[];
  paraShading?: string;
  /** `null` removes an inherited pattern (#3368). */
  paraShadingPattern?: ShadingPattern | null;
  paraBorders?: ParagraphBorderPatch;
  numId?: string;
  ilvl?: number;
  basedOn?: string;
  /** `w:vanish`: the text is hidden (#2760). */
  vanish?: boolean;
  isDefault?: boolean;
  /** Complex-script values, used instead of the Latin ones by right-to-left runs (#2600). */
  complexScript?: boolean;
  fontSizeCs?: number;
  fontFamilyCs?: string;
  boldCs?: boolean;
  italicCs?: boolean;
}
