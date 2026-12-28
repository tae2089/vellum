import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import type { DocxPageSetup } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseRelationships } from "../docx-xml.js";

/** `w:footnotePr` / `w:endnotePr` settings, carried on each section's page setup. */
export type NoteSetup = DocxPageSetup & {
  footnoteStart?: number;
  footnoteRestart?: boolean;
  footnoteEachPage?: boolean;
  footnoteBeneathText?: boolean;
  endnoteStart?: number;
  /** Link targets of `footnotes.xml` and `endnotes.xml`, by relationship ID. */
  footnoteLinks?: Record<string, string>;
  endnoteLinks?: Record<string, string>;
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
    const restart = read("footnote", "w:numRestart");
    if (restart === "eachSect") setup.footnoteRestart = true;
    if (restart === "eachPage") setup.footnoteEachPage = true;
    if (read("footnote", "w:pos") === "beneathText") setup.footnoteBeneathText = true;
  }
}

/** Puts the link targets of the note parts where the note labels can read them (#2591). */
export async function readNoteLinks(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  budget: ZipReadBudget,
  setup?: DocxPageSetup,
): Promise<void> {
  if (!setup) return;
  for (const kind of ["footnote", "endnote"] as const) {
    const entry = byName.get(`word/_rels/${kind}s.xml.rels`);
    if (!entry) continue;
    const rels = parseRelationships(await readZipEntryText(bytes, entry, { budget }));
    const targets = [...rels].map(([id, rel]) => [id, rel.target]);
    (setup as NoteSetup)[`${kind}Links`] = Object.fromEntries(targets);
  }
}
