import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PptxBox } from "../pptx-group.js";
import { emuToPt } from "../pptx-helpers.js";

export function parseOptionalTransform(xml: string): PptxBox | null {
  const xfrm = matchTagBlocks(xml, "a:xfrm")[0] ?? matchTagBlocks(xml, "p:xfrm")[0];
  if (!xfrm) return null;
  const off = matchTagBlocks(xfrm.body, "a:off")[0];
  const ext = matchTagBlocks(xfrm.body, "a:ext")[0];
  if (!off && !ext) return null;
  // Preserve exact shape/connector dimensions including 0-height/width lines and thin dividers (#1025).
  return {
    x: emuToPt(off ? getXmlAttr(off.header, "x") : null, 0),
    y: emuToPt(off ? getXmlAttr(off.header, "y") : null, 0),
    width: Math.max(0, emuToPt(ext ? getXmlAttr(ext.header, "cx") : null, 640)),
    height: Math.max(0, emuToPt(ext ? getXmlAttr(ext.header, "cy") : null, 80)),
  };
}
