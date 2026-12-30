import { SaxesParser, type SaxesTagNS } from "saxes";
import { VellumError } from "./errors.js";

export const XFA_DATA_NAMESPACE = "http://www.xfa.org/schema/xfa-data/1.0/";
const XDP_NAMESPACE = "http://ns.adobe.com/xdp/";

export interface XfaDataElementSpan {
  tag: string;
  start: number;
  end: number;
  openTagEnd: number;
  closeTagStart: number;
  selfClosing: boolean;
  namespaced: boolean;
  preserveSpace: boolean;
}

interface DataOpening {
  tag: SaxesTagNS;
  start: number;
  openTagEnd: number;
  preserveSpace: boolean;
}

export function resolveXfaXmlSpace(value: string | undefined, inherited: boolean): boolean {
  if (value === "preserve") return true;
  return value !== "default" && inherited;
}

function shouldTrack(tag: SaxesTagNS, allowLegacy: boolean): boolean {
  if (tag.local !== "data") return false;
  if (tag.uri === XFA_DATA_NAMESPACE) return true;
  return allowLegacy && tag.prefix === "" && tag.uri === "";
}

function pairedCloseStart(
  xml: string,
  name: string,
  openTagEnd: number,
  end: number,
): number | null {
  const start = xml.lastIndexOf("</", end - 1);
  // Saxes can emit recovered close events for mismatched tags. Only splice the actual close.
  return start >= openTagEnd && xml.slice(start + 2, end - 1).trimEnd() === name ? start : null;
}

function finishSpan(xml: string, opening: DataOpening, end: number): XfaDataElementSpan | null {
  const { tag, start, openTagEnd, preserveSpace } = opening;
  const closeTagStart = tag.isSelfClosing ? end : pairedCloseStart(xml, tag.name, openTagEnd, end);
  if (closeTagStart === null) return null;
  return {
    tag: tag.name,
    start,
    end,
    openTagEnd,
    closeTagStart,
    selfClosing: tag.isSelfClosing,
    namespaced: tag.uri === XFA_DATA_NAMESPACE,
    preserveSpace,
  };
}

function createXfaPacketParser(): SaxesParser<{ xmlns: true }> {
  const parser = new SaxesParser({
    xmlns: true,
    fragment: true,
    // Older standalone packets omit the standard namespace declarations.
    additionalNamespaces: { xfa: XFA_DATA_NAMESPACE, xdp: XDP_NAMESPACE },
  });
  parser.on("error", () => {
    // Packet fragments can omit their enclosing XDP document. Spans still require real tags.
  });
  return parser;
}

/** Locates the actual closing tag of a paired XDP document root, regardless of its prefix. */
export function findXdpRootCloseStart(xml: string): number | null {
  const parser = createXfaPacketParser();
  let sawRoot = false;
  let root: { tag: SaxesTagNS; openTagEnd: number } | undefined;
  let closeStart: number | null = null;
  parser.on("opentag", (tag) => {
    if (sawRoot) return;
    sawRoot = true;
    if (tag.local === "xdp" && tag.uri === XDP_NAMESPACE && !tag.isSelfClosing) {
      root = { tag, openTagEnd: parser.position };
    }
  });
  parser.on("closetag", (tag) => {
    if (root?.tag === tag) {
      closeStart = pairedCloseStart(xml, tag.name, root.openTagEnd, parser.position);
    }
  });
  parser.write(xml).close();
  return closeStart;
}

/** Indexes data packet boundaries so the template scan can skip the entire packet. */
export function findXfaDataPacketEnds(xml: string): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  if (!xml.includes("data")) return ends;
  const parser = createXfaPacketParser();
  let tagStart = 0;
  let packet: { tag: SaxesTagNS; start: number } | undefined;
  parser.on("opentagstart", () => {
    tagStart = xml.lastIndexOf("<", parser.position - 1);
  });
  parser.on("opentag", (tag) => {
    if (packet || (tag.local !== "datasets" && tag.local !== "data")) return;
    if (tag.uri === XFA_DATA_NAMESPACE || (tag.uri === "" && tag.prefix === "")) {
      packet = { tag, start: tagStart };
    }
  });
  parser.on("closetag", (tag) => {
    if (packet?.tag !== tag) return;
    ends.set(packet.start, parser.position);
    packet = undefined;
  });
  parser.write(xml).close();
  if (packet) ends.set(packet.start, xml.length);
  return ends;
}

/** Resolves the XFA data QName in scope and retains byte-for-byte source ranges for the writer. */
export function findFirstDataElementSpan(
  xml: string,
  allowLegacy = true,
): XfaDataElementSpan | null {
  if (!xml.includes("data")) return null;
  const parser = createXfaPacketParser();
  let tagStart = 0;
  let opening: DataOpening | undefined;
  let legacy: XfaDataElementSpan | null = null;
  let namespaced: XfaDataElementSpan | null = null;
  const found = Symbol("XFA data span found");
  const spaceScope: boolean[] = [];
  parser.on("opentagstart", () => {
    tagStart = xml.lastIndexOf("<", parser.position - 1);
  });
  parser.on("opentag", (tag) => {
    const preserveSpace = resolveXfaXmlSpace(
      tag.attributes["xml:space"]?.value,
      spaceScope.at(-1) ?? false,
    );
    spaceScope.push(preserveSpace);
    if (!opening && shouldTrack(tag, allowLegacy && legacy === null)) {
      opening = { tag, start: tagStart, openTagEnd: parser.position, preserveSpace };
    }
  });
  parser.on("closetag", (tag) => {
    spaceScope.pop();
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
