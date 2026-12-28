import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";

const UNAVAILABLE_PICTURE = "pptx-image-unavailable:/";

export function unavailablePictureLabel(path: string): string | undefined {
  return path.startsWith(UNAVAILABLE_PICTURE) ? path.slice(UNAVAILABLE_PICTURE.length) : undefined;
}

/** Never dereference linked-only images; use the original frame as a missing-media placeholder. */
export function pictureMediaPath(
  body: string,
  blipHeader: string | undefined,
  relationships: ReadonlyMap<string, string>,
): string | undefined {
  if (blipHeader === undefined) return undefined;
  const embed = getXmlAttr(blipHeader, "r:embed");
  const path = embed ? relationships.get(embed) : undefined;
  if (path && !/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  const props = matchTagBlocks(body, "p:cNvPr")[0]?.header ?? "";
  const raw = getXmlAttr(props, "descr") || getXmlAttr(props, "name") || "Picture";
  const label =
    raw
      .replace(/[\\/:\s]+/g, " ")
      .trim()
      .slice(0, 160) || "Picture";
  return `${UNAVAILABLE_PICTURE}${label}`;
}
