import type { DocxStyleDef } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

type XmlBlock = ReturnType<typeof matchTagBlocks>[number];

function val(body: string, tag: string) {
  return getXmlAttr(matchTagBlocks(body, tag)[0]?.header ?? "", "w:val");
}

function numberingAbstractIds(nums: XmlBlock[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const { header, body } of nums) {
    const id = getXmlAttr(header, "w:numId");
    const abstract = val(body, "w:abstractNumId");
    if (id && abstract) ids.set(id, abstract);
  }
  return ids;
}

export function numberingStyleTargets(
  abstracts: XmlBlock[],
  instances: XmlBlock[],
  styles: ReadonlyMap<string, Pick<DocxStyleDef, "numId">> | undefined,
): Map<string, string> {
  const styleLinks = new Map<string, string>();
  const requests = new Map<string, string>();
  for (const { header, body } of abstracts) {
    const id = getXmlAttr(header, "w:abstractNumId");
    if (!id) continue;
    const style = val(body, "w:styleLink");
    const target = val(body, "w:numStyleLink");
    if (style && !styleLinks.has(style)) styleLinks.set(style, id);
    if (target) requests.set(id, target);
  }
  if (requests.size === 0) return requests;
  const numIds = numberingAbstractIds(instances);
  const next = new Map<string, string>();
  for (const [id, style] of requests) {
    const abstract = numIds.get(styles?.get(style)?.numId ?? "");
    const target = abstract && abstract !== id ? abstract : styleLinks.get(style);
    if (target) next.set(id, target);
  }
  return resolveTargets(next);
}

function resolveTargets(next: ReadonlyMap<string, string>): Map<string, string> {
  const resolved = new Map<string, string>();
  for (const id of next.keys()) {
    const path = new Set<string>();
    let target = id;
    while (next.has(target) && !resolved.has(target) && !path.has(target)) {
      path.add(target);
      target = next.get(target) ?? target;
    }
    const cycle = path.has(target);
    for (const alias of path) resolved.set(alias, cycle ? alias : (resolved.get(target) ?? target));
  }
  return resolved;
}
