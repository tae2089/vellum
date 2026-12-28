import { matchBalancedTags } from "../../office-xml-balance.js";
import { stripBalancedXmlTags } from "../docx-run-parser.js";
import { mergeRunCharStyle } from "../docx-style-props.js";
import { dropDeletedContent } from "../docx-table/deleted-content.js";
import type { DocxStyleDef } from "../docx-types.js";
import { resolveToggle } from "../docx-xml.js";
import { paragraphMarkProperties } from "./paragraph-mark.js";
import { resolveParagraphStyle } from "./paragraph-meta.js";

type StyleContext = Parameters<typeof resolveParagraphStyle>[1];

function hiddenRuns(xml: string, style: DocxStyleDef, ctx: StyleContext): string {
  const runs = matchBalancedTags(xml, ["w:r"]);
  return stripBalancedXmlTags(
    xml,
    runs.filter((run) => {
      const props = matchBalancedTags(run.body, ["w:rPr"])[0]?.body ?? "";
      return resolveToggle(
        props,
        "w:vanish",
        Boolean(mergeRunCharStyle(props, ctx.styles, style)?.vanish),
      );
    }),
  );
}

/** Keep hidden runs out before moving visible text into a paragraph with a different style. */
function prepareInheritedHiddenMarks(xml: string, ctx: StyleContext): string {
  const parts: string[] = [];
  let start = 0;
  let previousHidden = false;
  for (const paragraph of matchBalancedTags(xml, ["w:p"])) {
    const pPr = matchBalancedTags(paragraph.body, ["w:pPr", "w:r"]).find(
      (tag) => tag.tag === "w:pPr",
    );
    const props = pPr?.body ?? "";
    const { styleDef } = resolveParagraphStyle(props, ctx);
    const inheritsHidden =
      Boolean(styleDef.vanish) && resolveToggle(paragraphMarkProperties(props), "w:vanish", true);
    if (inheritsHidden || (previousHidden && !pPr)) {
      parts.push(xml.slice(start, paragraph.start));
      const content = inheritsHidden ? hiddenRuns(paragraph.body, styleDef, ctx) : paragraph.body;
      // Preserve the last paragraph's own formatting if it originally had no property element.
      const prepared = pPr
        ? pPr.selfClosing
          ? content.replace(pPr.full, "<w:pPr></w:pPr>")
          : content
        : `<w:pPr></w:pPr>${content}`;
      parts.push(`<w:p${paragraph.attrs}>${prepared}</w:p>`);
      start = paragraph.end;
    }
    previousHidden = inheritsHidden;
  }
  return parts.length ? parts.join("") + xml.slice(start) : xml;
}

export function applyDocxFinalParagraphView(xml: string, ctx: StyleContext): string {
  const hidesByStyle =
    resolveParagraphStyle("", ctx).styleDef.vanish ||
    (xml.includes("<w:pStyle") && [...ctx.styles.values()].some((style) => style.vanish));
  if (!hidesByStyle) return dropDeletedContent(xml);
  return dropDeletedContent(prepareInheritedHiddenMarks(xml, ctx), (pPr) =>
    Boolean(resolveParagraphStyle(pPr, ctx).styleDef.vanish),
  );
}
