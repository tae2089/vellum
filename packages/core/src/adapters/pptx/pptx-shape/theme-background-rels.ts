import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { parsePptxRels } from "../pptx-links.js";

/** Read embedded picture relationships relative to the owning OOXML part. */
export async function readFillPictureRelationships(
  partPath: string | undefined,
  readXml: (path: string) => Promise<string>,
  partXml: string,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (!partPath || !partXml.includes("<a:blipFill")) return;
  const split = partPath.lastIndexOf("/");
  const dir = partPath.slice(0, split);
  const name = partPath.slice(split + 1);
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

export { readFillPictureRelationships as readThemeRelationships };
