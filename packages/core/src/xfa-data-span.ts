import { SaxesParser, type SaxesTagNS } from "saxes";
import { VellumError } from "./errors.js";

export const XFA_DATA_NAMESPACE = "http://www.xfa.org/schema/xfa-data/1.0/";

export interface XfaDataElementSpan {
  tag: string;
  start: number;
  end: number;
  openTagEnd: number;
  closeTagStart: number;
  selfClosing: boolean;
  namespaced: boolean;
}

interface DataOpening {
  tag: SaxesTagNS;
  start: number;
  openTagEnd: number;
}

function shouldTrack(tag: SaxesTagNS, allowLegacy: boolean): boolean {
  if (tag.local !== "data") return false;
  if (tag.uri === XFA_DATA_NAMESPACE) return true;
  return allowLegacy && tag.prefix === "" && tag.uri === "";
}

function finishSpan(xml: string, opening: DataOpening, end: number): XfaDataElementSpan | null {
  const { tag, start, openTagEnd } = opening;
  const closeTagStart = tag.isSelfClosing ? end : xml.lastIndexOf("</", end - 1);
  // Saxes can emit recovered close events for mismatched tags. Only splice the actual close.
  if (
    !tag.isSelfClosing &&
    (closeTagStart < openTagEnd || xml.slice(closeTagStart + 2, end - 1).trimEnd() !== tag.name)
  ) {
    return null;
  }
  return {
    tag: tag.name,
    start,
    end,
    openTagEnd,
    closeTagStart,
    selfClosing: tag.isSelfClosing,
    namespaced: tag.uri === XFA_DATA_NAMESPACE,
  };
}

/** Resolves the XFA data QName in scope and retains byte-for-byte source ranges for the writer. */
export function findFirstDataElementSpan(
  xml: string,
  allowLegacy = true,
): XfaDataElementSpan | null {
  if (!xml.includes("data")) return null;
  const parser = new SaxesParser({
    xmlns: true,
    fragment: true,
    // Older standalone packets omit the standard xfa declaration.
    additionalNamespaces: { xfa: XFA_DATA_NAMESPACE },
  });
  let tagStart = 0;
  let opening: DataOpening | undefined;
  let legacy: XfaDataElementSpan | null = null;
  let namespaced: XfaDataElementSpan | null = null;
  const found = Symbol("XFA data span found");
  parser.on("error", () => {
    // Packet fragments can omit their enclosing XDP document. Spans still require real tags.
  });
  parser.on("opentagstart", () => {
    tagStart = xml.lastIndexOf("<", parser.position - 1);
  });
  parser.on("opentag", (tag) => {
    if (!opening && shouldTrack(tag, allowLegacy && legacy === null)) {
      opening = { tag, start: tagStart, openTagEnd: parser.position };
    }
  });
  parser.on("closetag", (tag) => {
    if (tag !== opening?.tag) return;
    const span = finishSpan(xml, opening, parser.position);
    if (!span) return;
    opening = undefined;
    if (span.namespaced) {
      namespaced = span;
      throw found;
    }
    legacy = span;
  });
  try {
    parser.write(xml).close();
  } catch (cause) {
    if (cause !== found) throw cause;
  }
  if (opening) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Unclosed XFA XML element <${opening.tag.name}>.`,
    );
  }
  return namespaced ?? legacy;
}
