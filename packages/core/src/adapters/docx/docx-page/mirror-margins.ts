import type { DocxPageSetup } from "../docx-types.js";

/** `settings.xml` `w:mirrorMargins`, carried on each section's page setup. */
type Mirrored = DocxPageSetup & { mirrorMargins?: boolean };

export function markMirrorMargins(settingsXml: string, setups: DocxPageSetup[]): void {
  if (!/<w:mirrorMargins\b(?![^>]*w:val="(?:0|false|off)")/.test(settingsXml)) return;
  for (const setup of setups) (setup as Mirrored).mirrorMargins = true;
}

/** Left and right trade places on even pages, so the wider margin stays at the binding (#2630). */
export function pageSetupFor(setup: DocxPageSetup, pageNumber: number): DocxPageSetup {
  if (!(setup as Mirrored).mirrorMargins || pageNumber % 2 !== 0) return setup;
  return { ...setup, marginLeft: setup.marginRight, marginRight: setup.marginLeft };
}
