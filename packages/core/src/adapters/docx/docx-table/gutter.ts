import type { DocxPageSetup } from "../docx-types.js";
import { resolveToggle } from "../docx-xml.js";
import { markTableGrid } from "./table-grid.js";

/** The binding gutter of a section, which `parseSectPrElement` adds to the left margin. */
type Guttered = DocxPageSetup & { gutterPt?: number };

/** `settings.xml` `w:gutterAtTop` binds the pages along the top instead (#3451). */
export function moveGutterToTop(settingsXml: string, setups: DocxPageSetup[]): void {
  // The other table setting that lives in settings.xml is read on the same visit.
  markTableGrid(settingsXml, setups);
  if (!resolveToggle(settingsXml, "w:gutterAtTop")) return;
  for (const setup of setups as Guttered[]) {
    const gutter = setup.gutterPt ?? 0;
    setup.marginLeft -= gutter;
    setup.marginTop += gutter;
    // Once moved, a second pass over the same section changes nothing.
    setup.gutterPt = 0;
  }
}
