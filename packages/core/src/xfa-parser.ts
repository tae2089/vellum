export type XfaFieldType = "text" | "checkbox" | "choice" | "date" | "numeric" | "signature";

export interface XfaFieldItem {
  name: string;
  caption: string;
  value: string;
  type: XfaFieldType;
  readOnly: true;
}

export interface XfaDocumentResult {
  isXfa: boolean;
  fields: XfaFieldItem[];
  warning?: string;
}

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function unescapeXml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => ENTITY_MAP[name] ?? full)
    .trim();
}

function extractFirstTagText(xml: string, tagPattern: string): string {
  const re = new RegExp(`<${tagPattern}\\b[^>]*>([\\s\\S]*?)</${tagPattern}>`, "i");
  const match = xml.match(re);
  if (!match?.[1]) return "";
  return unescapeXml(match[1].replace(/<[^>]+>/g, " "));
}

function inferXfaFieldType(fieldBody: string): XfaFieldType {
  if (/<(?:signature|signatureEdit)\b/i.test(fieldBody)) return "signature";
  if (/<checkButton\b/i.test(fieldBody)) return "checkbox";
  if (/<choiceList\b/i.test(fieldBody)) return "choice";
  if (/<dateTimeEdit\b/i.test(fieldBody) || /<date\b/i.test(fieldBody)) return "date";
  if (/<numericEdit\b/i.test(fieldBody) || /<(?:integer|decimal|float)\b/i.test(fieldBody)) {
    return "numeric";
  }
  return "text";
}

function extractDatasetValues(xml: string): Map<string, string> {
  const values = new Map<string, string>();
  const dataBlock = xml.match(/<(?:xfa:)?data\b[^>]*>([\s\S]*?)<\/(?:xfa:)?data>/i)?.[1];
  if (!dataBlock) return values;
  const leafRe = /<([A-Za-z_][\w.-]*)\b[^>]*>([^<]+)<\/\1>/g;
  for (const match of dataBlock.matchAll(leafRe)) {
    const key = match[1];
    const val = match[2];
    if (key && val !== undefined) {
      values.set(key, unescapeXml(val));
    }
  }
  return values;
}

/**
 * Checks whether raw PDF bytes declare an `/XFA` form stream inside `/AcroForm`.
 */
export function detectXfaInPdf(pdfBytes: Uint8Array): boolean {
  const latin1 = new TextDecoder("latin1").decode(pdfBytes);
  return /\/XFA\s*(?:\[|\d+\s+\d+\s+R)/.test(latin1);
}

/**
 * Parses XFA template/dataset XML into read-only field items as a safe fallback
 * when dynamic XFA JavaScript execution is unavailable.
 */
export function parseXfaXml(xml: string): XfaDocumentResult {
  if (!xml || !/<(?:template|xfa:datasets|field)\b/i.test(xml)) {
    return { isXfa: false, fields: [] };
  }
  const datasetValues = extractDatasetValues(xml);
  const fields: XfaFieldItem[] = [];
  const fieldRe = /<field\b([^>]*)>([\s\S]*?)<\/field>/gi;
  const seenNames = new Set<string>();

  for (const match of xml.matchAll(fieldRe)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const nameMatch = attrs.match(/\bname\s*=\s*"([^"]+)"|\bname\s*=\s*'([^']+)'/i);
    const name = unescapeXml(nameMatch?.[1] ?? nameMatch?.[2] ?? "");
    if (!name) continue;
    const caption = extractFirstTagText(body, "caption") || name;
    const valueBody = body
      .replace(/<caption\b[^>]*>[\s\S]*?<\/caption>/gi, "")
      .replace(/<ui\b[^>]*>[\s\S]*?<\/ui>/gi, "")
      .replace(/<font\b[^>]*>[\s\S]*?<\/font>/gi, "");
    const inlineValue =
      extractFirstTagText(valueBody, "value") ||
      extractFirstTagText(valueBody, "text") ||
      extractFirstTagText(valueBody, "date") ||
      extractFirstTagText(valueBody, "integer") ||
      extractFirstTagText(valueBody, "decimal");
    const value = datasetValues.get(name) ?? inlineValue;
    seenNames.add(name);
    fields.push({
      name,
      caption,
      value,
      type: inferXfaFieldType(body),
      readOnly: true,
    });
  }

  for (const [name, value] of datasetValues) {
    if (!seenNames.has(name)) {
      fields.push({
        name,
        caption: name,
        value,
        type: "text",
        readOnly: true,
      });
    }
  }

  return {
    isXfa: true,
    fields,
    warning:
      "Dynamic XFA forms are displayed in read-only compatibility mode (scripts are disabled).",
  };
}
