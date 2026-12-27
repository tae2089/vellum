import { matchBalancedTags } from "../office-xml-balance.js";
import { directProperty } from "./docx-horizontal-merge.js";
import { getXmlAttr } from "./docx-xml.js";

// Skip prior row properties inside change tracking, and inline deleted runs.
export function isVisibleRow({ body }: { body: string }) {
  const markers = matchBalancedTags(directProperty(body, "w:trPr", "w:tc"), [
    "w:hidden",
    "w:del",
    "w:trPrChange",
  ]);
  return !markers.some(
    (m) =>
      m.tag === "w:del" ||
      (m.tag === "w:hidden" &&
        !["false", "off", "0"].includes(getXmlAttr(m.attrs, "w:val")?.toLowerCase() ?? "")),
  );
}
