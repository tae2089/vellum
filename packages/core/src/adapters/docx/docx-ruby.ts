import type { DocxRunStyle } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, parseRunStyle } from "./docx-xml.js";
import { decodeXmlTextWithCdata } from "./docx-xml-utils.js";

function text(xml: string) {
  return matchTagBlocks(xml, "w:t")
    .map((t) => decodeXmlTextWithCdata(t.body))
    .join("");
}

export function parseRuby(xml: string, outer: DocxRunStyle) {
  const base = matchTagBlocks(xml, "w:rubyBase")[0]?.body ?? "";
  const reading = matchTagBlocks(xml, "w:rt")[0]?.body ?? "";
  const props = matchTagBlocks(xml, "w:rubyPr")[0]?.body ?? "";
  const basePr = matchTagBlocks(base, "w:rPr")[0]?.body;
  const style = basePr
    ? parseRunStyle(basePr, {
        ...outer,
        highlight: outer.highlight ?? undefined,
        headingLevel: null,
      })
    : outer;
  const baseText = text(base);
  const annotation = text(reading);
  if (!baseText || !annotation) return { text: baseText || annotation, style };
  const halfPoints = (tag: string, fallback: number) => {
    const raw = getXmlAttr(matchTagBlocks(props, tag)[0]?.header ?? "", "w:val");
    const pt = Number.parseFloat(raw ?? "") / 2;
    return Number.isFinite(pt) && pt > 0 ? Math.min(pt, style.fontSize * 3) : fallback;
  };
  const rtPr = matchTagBlocks(reading, "w:rPr")[0]?.body ?? "";
  const rt = parseRunStyle(rtPr, {
    ...style,
    highlight: style.highlight ?? undefined,
    headingLevel: null,
    fontSize: style.fontSize / 2,
  });
  const ruby = {
    text: annotation,
    fontSize: halfPoints("w:hps", rt.fontSize),
    raise: halfPoints("w:hpsRaise", style.fontSize + 1),
    color: rt.color,
    fontFamily: rt.fontFamily,
  };
  return { text: baseText, style: { ...style, ruby } };
}

export function rubyExtra(runs: readonly { style: DocxRunStyle }[]): number {
  let extra = 0;
  for (const { style } of runs) {
    const rt = style.ruby;
    if (rt) extra = Math.max(extra, rt.raise + rt.fontSize - style.fontSize * 0.85);
  }
  return extra;
}

export function rubyRunXml(node: { tag: string; full: string; body: string }) {
  return node.tag === "w:ruby" ? node.full : node.body;
}
