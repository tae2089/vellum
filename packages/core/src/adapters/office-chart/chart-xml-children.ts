import { getXmlAttr } from "../office-xml-attributes.js";
import type { BalancedTagMatch } from "../office-xml-balance.js";
import { readOfficeDirectChildren } from "../office-xml-children.js";
import { officeNamespacePrefix } from "../office-xml-namespaces.js";

export interface ChartXmlChild extends BalancedTagMatch {
  localName: string;
}

function isChartChild(child: BalancedTagMatch, parentScopes: readonly string[]): boolean {
  const colon = child.tag.indexOf(":");
  const prefix = colon < 0 ? "" : child.tag.slice(0, colon);
  const declaration = prefix ? `xmlns:${prefix}` : "xmlns";
  const local = getXmlAttr(child.attrs, declaration);
  if (local !== null) return officeNamespacePrefix(local) === "c";
  for (const attrs of parentScopes) {
    const uri = getXmlAttr(attrs, declaration);
    if (uri !== null) return officeNamespacePrefix(uri) === "c";
  }
  // Office parts normally use a canonical c: prefix after OPC normalization.
  return prefix === "c";
}

/** Reads direct chart children, with namespace scopes ordered nearest parent first. */
export function readChartChildren(
  xml: string,
  parentScopes: readonly string[] = [],
): ChartXmlChild[] {
  return readOfficeDirectChildren(xml).flatMap((child) =>
    isChartChild(child, parentScopes)
      ? [{ ...child, localName: child.tag.slice(child.tag.indexOf(":") + 1) }]
      : [],
  );
}

export function chartChildValue(
  children: readonly ChartXmlChild[],
  name: string,
): string | undefined {
  const child = children.find(({ localName }) => localName === name);
  return child ? (getXmlAttr(child.attrs, "val") ?? undefined) : undefined;
}

export interface ChartAxisMarkup {
  element: ChartXmlChild;
  children: readonly ChartXmlChild[];
  scopes: readonly string[];
  id: string | undefined;
  position: string | undefined;
}

export function readChartAxisMarkup(plotArea: string, attrs: string): ChartAxisMarkup[] {
  return readChartChildren(plotArea, [attrs]).flatMap((element) => {
    if (
      element.localName !== "catAx" &&
      element.localName !== "dateAx" &&
      element.localName !== "valAx"
    ) {
      return [];
    }
    const scopes = [element.attrs, attrs];
    const children = readChartChildren(element.body, scopes);
    const id = chartChildValue(children, "axId") || undefined;
    const position = chartChildValue(children, "axPos");
    return [{ element, scopes, children, id, position }];
  });
}
