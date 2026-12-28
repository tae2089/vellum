/** How a table or paragraph border is drawn, from the `w:val` of its edge. */
export type DocxBorderStyle =
  | "single"
  | "dashed"
  | "dotted"
  | "dashDot"
  | "dashDotDot"
  | "double"
  | "triple"
  | "thinThick"
  | "thickThin"
  | "thinThickThin"
  | "wave"
  | "doubleWave"
  /** The raised and sunken looks, shaded by the side they are on (#3449). */
  | "emboss"
  | "engrave"
  | "outset"
  | "inset"
  | "none"
  | "nil";
