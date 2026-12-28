import type { DocxPageSetup } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

/** `w:footnotePr` / `w:endnotePr` settings, carried on each section's page setup. */
export type NoteSetup = DocxPageSetup & {
  footnoteStart?: number;
  footnoteRestart?: boolean;
  footnoteBeneathText?: boolean;
  endnoteStart?: number;
};

function value(xml: string, kind: string, tag: string): string | undefined {
  const props = matchTagBlocks(xml, `w:${kind}Pr`)[0]?.body ?? "";
  return getXmlAttr(matchTagBlocks(props, tag)[0]?.header ?? "", "w:val") ?? undefined;
}

/** Section settings win over the document's (#2611). */
export function markNoteSettings(
  settingsXml: string,
  sections: Array<{ pageSetup: DocxPageSetup; sectPrXml?: string }>,
): void {
  for (const section of sections) {
    const read = (kind: string, tag: string) =>
      value(section.sectPrXml ?? "", kind, tag) ?? value(settingsXml, kind, tag);
    const setup = section.pageSetup as NoteSetup;
    const footnoteStart = Number(read("footnote", "w:numStart")) || undefined;
    const endnoteStart = Number(read("endnote", "w:numStart")) || undefined;
    if (footnoteStart) setup.footnoteStart = footnoteStart;
    if (endnoteStart) setup.endnoteStart = endnoteStart;
    if (read("footnote", "w:numRestart") === "eachSect") setup.footnoteRestart = true;
    if (read("footnote", "w:pos") === "beneathText") setup.footnoteBeneathText = true;
  }
}
