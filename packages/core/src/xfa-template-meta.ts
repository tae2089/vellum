export interface XfaFieldGeometry {
  xPt?: number;
  yPt?: number;
  widthPt?: number;
  heightPt?: number;
  pageIndex?: number;
}

function readAttrValue(attrs: string, attrName: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(attrs);
  return m?.[1] ?? m?.[2];
}

/** Converts an XFA measurement string (`in`, `mm`, `cm`, `pt`, or bare number) to PDF points (#823). */
export function parseXfaLengthPt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(in|mm|cm|pt)?\s*$/i.exec(raw);
  if (!m?.[1]) return undefined;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num)) return undefined;
  const unit = (m[2] ?? "pt").toLowerCase();
  if (unit === "in") return num * 72;
  if (unit === "mm") return (num * 72) / 25.4;
  if (unit === "cm") return (num * 72) / 2.54;
  return num;
}

/** Extracts optional XFA field geometry (`x`, `y`, `w`, `h`) and page index from XML attributes (#823). */
export function parseXfaFieldGeometry(attrs: string, pageIndex?: number): XfaFieldGeometry {
  const xPt = parseXfaLengthPt(readAttrValue(attrs, "x"));
  const yPt = parseXfaLengthPt(readAttrValue(attrs, "y"));
  const widthPt = parseXfaLengthPt(readAttrValue(attrs, "w"));
  const heightPt = parseXfaLengthPt(readAttrValue(attrs, "h"));
  const out: XfaFieldGeometry = {};
  if (xPt !== undefined) out.xPt = xPt;
  if (yPt !== undefined) out.yPt = yPt;
  if (widthPt !== undefined) out.widthPt = widthPt;
  if (heightPt !== undefined) out.heightPt = heightPt;
  if (pageIndex !== undefined) out.pageIndex = pageIndex;
  return out;
}

function unescapeChoiceItem(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
    .trim();
}

/** Extracts choice list options from XFA `<items>` blocks, preferring display items over `save="1"` (#823). */
export function extractXfaChoiceOptions(fieldBody: string): string[] | undefined {
  const blocks = [...fieldBody.matchAll(/<items\b([^>]*)>([\s\S]*?)<\/items>/gi)];
  if (blocks.length === 0) return undefined;
  const preferred = blocks.find((b) => !/\bsave\s*=\s*["']1["']/i.test(b[1] ?? "")) ?? blocks[0];
  const inner = preferred?.[2] ?? "";
  const items = [
    ...inner.matchAll(
      /<(?:text|integer|decimal|date)\b[^>]*>([\s\S]*?)<\/(?:text|integer|decimal|date)>/gi,
    ),
  ]
    .map((m) => unescapeChoiceItem(m[1] ?? ""))
    .filter((v) => v.length > 0);
  return items.length > 0 ? items : undefined;
}
