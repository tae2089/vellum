/** The DrawingML scheme names of the theme slots, in the order `parseXlsxThemeSlots` keeps. */
const SCHEME_NAMES = [
  "lt1",
  "dk1",
  "lt2",
  "dk2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
];

/** The workbook's theme colours by scheme name, as charts refer to them (#2521). */
export function chartTheme(slots: readonly string[] | undefined): ReadonlyMap<string, string> {
  return new Map(SCHEME_NAMES.flatMap((name, i) => (slots?.[i] ? [[name, slots[i]]] : [])));
}
