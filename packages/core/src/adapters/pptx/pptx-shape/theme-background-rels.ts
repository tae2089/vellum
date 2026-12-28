import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { parsePptxRels } from "../pptx-links.js";

/** Read image relationships relative to the chosen theme entry, not the slide or master. */
export async function readThemeRelationships(
  themePath: string | undefined,
  readXml: (path: string) => Promise<string>,
  themeXml: string,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (!themePath || !themeXml.includes("<a:blipFill")) return;
  const split = themePath.lastIndexOf("/");
  const dir = themePath.slice(0, split);
  const name = themePath.slice(split + 1);
  if (split < 0 || !name) return;
  const xml = await readXml(`${dir}/_rels/${name}.rels`);
  const rels = parsePptxRels(xml, dir);
  for (const node of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(node.header, "Id");
    const target = getXmlAttr(node.header, "Target") ?? "";
    if (
      id &&
      (getXmlAttr(node.header, "TargetMode")?.toLowerCase() === "external" ||
        /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target))
    )
      rels.delete(id);
  }
  return rels;
}
