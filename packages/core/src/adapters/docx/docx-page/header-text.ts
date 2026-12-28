import { classifyFieldInstr } from "../docx-field-instruction.js";
import type { DocxRelationship } from "../docx-types.js";
import { decodeXmlEntities, getXmlAttr } from "../docx-xml.js";

// A link stays in the template as `\uE002url\uE003text\uE002\uE003` until it is laid out.

const linkMark = (url: string) => `<w:t>\uE002${url.replaceAll("<", "%3C")}\uE003</w:t>`;

/** Turns `w:hyperlink` elements with a relationship target into link marks (#2590). */
function markLinks(xml: string, rels?: ReadonlyMap<string, DocxRelationship>): string {
  return xml.replace(
    /<w:hyperlink\b([^>]*[^>/])>([\s\S]*?)<\/w:hyperlink>/g,
    (whole, attrs: string, body: string) => {
      const target = rels?.get(getXmlAttr(attrs, "r:id") ?? "")?.target;
      if (!target) return whole;
      return `${linkMark(target.replaceAll("&", "&amp;"))}${body}${linkMark("")}`;
    },
  );
}

interface FieldFrame {
  instr: string;
  inResult: boolean;
  token: string | null;
}

function handleFldChar(type: string | null, stack: FieldFrame[], out: string[]): void {
  const kind = type?.toLowerCase();
  if (kind === "begin") {
    stack.push({ instr: "", inResult: false, token: null });
    return;
  }
  const top = stack.at(-1);
  if (!top) return;
  if (kind === "separate") {
    top.inResult = true;
    top.token = classifyFieldInstr(top.instr);
    if (top.token) out.push(top.token);
  } else if (kind === "end") {
    stack.pop();
    // A field without a saved result has no `separate` to classify it (#3408). Inside
    // another field's instruction it stays hidden.
    if (!top.inResult && stack.every((outer) => outer.inResult)) {
      const token = classifyFieldInstr(top.instr);
      if (token) out.push(token);
    }
  }
}

function simpleField(attrs: string, inner: string, out: string[]): void {
  const token = classifyFieldInstr(getXmlAttr(attrs, "w:instr") ?? "");
  if (token) {
    // The number takes the format of the field's saved run (#3423).
    const format = /\uE005[^\uE006]+\uE006/.exec(inner)?.[0];
    out.push(format ? `${format}${token}\uE005\uE006` : token);
    return;
  }
  for (const [, value] of inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g))
    out.push(decodeXmlEntities(value ?? ""));
}

function processHeaderToken(
  tag: string,
  attrs: string,
  body: string | undefined,
  stack: FieldFrame[],
  out: string[],
): void {
  if (tag === "w:fldChar") {
    handleFldChar(getXmlAttr(attrs, "w:fldCharType"), stack, out);
    return;
  }
  if (tag === "w:instrText") {
    const top = stack.at(-1);
    if (top && !top.inResult) top.instr += decodeXmlEntities(body ?? "");
    return;
  }
  if (tag === "w:fldSimple") {
    simpleField(attrs, body ?? "", out);
    return;
  }
  const suppressed = stack.some((f) => !f.inResult || f.token !== null);
  if (suppressed) return;
  if (tag === "w:t") out.push(decodeXmlEntities(body ?? ""));
  else out.push("\t");
}

export function extractHeaderFragmentText(
  xml: string,
  rels?: ReadonlyMap<string, DocxRelationship>,
): string {
  const out: string[] = [];
  const stack: FieldFrame[] = [];
  const tokenPattern =
    /<(w:fldSimple|w:fldChar|w:instrText|w:t|w:tab|w:ptab)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  // Tab stop definitions in `w:pPr` are not tabs in the text.
  const content = markLinks(xml.replace(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/g, ""), rels);
  let match = tokenPattern.exec(content);
  while (match !== null) {
    processHeaderToken(match[1] ?? "", match[2] ?? "", match[3], stack, out);
    match = tokenPattern.exec(content);
  }
  const text = out.join("");
  return text.trim() ? text.replace(/^[ \r\n]+|[ \r\n]+$/g, "") : "";
}
