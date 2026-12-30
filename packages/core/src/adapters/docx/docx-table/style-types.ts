import type { DocxAlign, DocxLineSpacing, DocxStyleDef } from "../docx-types.js";
import type { ShadingPattern } from "./shading-pattern-props.js";

/** Run and indent settings a table style gives its cells (#3434). */
export type DocxTableStyleFormat = Partial<
  Pick<
    DocxStyleDef,
    | "fontFamily"
    | "eastAsiaFontFamily"
    | "underline"
    | "underlineStyle"
    | "underlineColor"
    | "caps"
    | "smallCaps"
    | "strike"
    | "doubleStrike"
    | "indentLeft"
    | "indentRight"
    | "firstLineIndent"
  >
>;

export interface DocxTableStyleRegion extends DocxTableStyleFormat {
  shading?: string;
  /** `null` removes the pattern a weaker region gives (#3714). */
  shadingPattern?: ShadingPattern | null;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  colorSource?: DocxStyleDef["colorSource"];
  fontSize?: number;
  borderColor?: string;
  borderSizePt?: number;
  align?: DocxAlign;
  spaceBefore?: number;
  spaceAfter?: number;
  lineSpacing?: DocxLineSpacing;
  vAlign?: "top" | "center" | "bottom";
}

/** Conditional `w:tblStylePr` regions beyond the first row and the odd row band. */
export type DocxTablePart =
  | "band2H"
  | "band1V"
  | "band2V"
  | "lastRow"
  | "firstCol"
  | "lastCol"
  | "nwCell"
  | "neCell"
  | "swCell"
  | "seCell";

export interface DocxTableStyleDef {
  id: string;
  basedOn?: string;
  /** What a paragraph style chain sets itself, without document defaults (default style if null). */
  paragraphStyle?: (styleId: string | null) => DocxStyleDef | undefined;
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  /** Formatting the style body gives every cell. */
  whole?: DocxTableStyleRegion;
  /** Rows or columns in one band (`w:tblStyleRowBandSize`/`ColBandSize`, default 1). */
  rowBandSize?: number;
  colBandSize?: number;
  firstRow?: DocxTableStyleRegion;
  band1H?: DocxTableStyleRegion;
  parts?: Partial<Record<DocxTablePart, DocxTableStyleRegion>>;
}
