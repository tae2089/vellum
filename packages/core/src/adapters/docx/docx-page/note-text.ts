import { expandHeaderFooterTemplate } from "../docx-header-footer.js";
import type { DocxFootnote, DocxRun } from "../docx-types.js";
import { decodeXmlTextWithCdata } from "../docx-xml-utils.js";
import { pageFieldToken } from "./body-fields.js";

/** A stretch of note text with the `w:rPr` of the run it came from. */
export interface NotePiece {
  text: string;
  rPr: string;
  /** `r:id` of the hyperlink around the text, or `#name` of the bookmark it goes to. */
  linkId?: string;
  /** Token of a `PAGE`/`NUMPAGES` field; `text` is what it saved. */
  pageField?: string;
}

const TOKEN =
  /<w:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/w:pPr>)|<w:rPr\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:rPr>)|<w:r[\s>]|<w:t\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:t>)|<w:(br|cr|tab)\b[^>]*>|<\/w:(p|tc|tr)>|<w:tbl[\s>]|<\/w:tbl>|<w:hyperlink\b[^>]*>|<\/w:hyperlink>|<w:fldChar\b[^>]*>|<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>|<w:fldSimple\b[^>]*>|<\/w:fldSimple>/g;

const ENDS: Record<string, string> = { p: "\n", tc: " | ", tr: "\n" };

interface Reader {
  pieces: NotePiece[];
  rPr: string;
  pending: string;
  tables: number;
  linkId?: string;
  fields: Array<{ instr: string; result: boolean; token?: string; shown?: boolean }>;
}

function push(reader: Reader, text: string) {
  // Before its separator a field holds only its instruction, nested results included.
  if (!text || reader.fields.some((field) => !field.result)) return;
  const field = reader.fields.at(-1);
  const { pieces, rPr, linkId } = reader;
  const before = pieces.length ? reader.pending : "";
  reader.pending = "";
  const last = pieces.at(-1);
  const pageField = field?.token;
  if (field && pageField) {
    // The saved result is one piece that layout replaces; the rest of it is dropped.
    if (field.shown) return;
    field.shown = true;
  }
  if (last && !pageField && !last.pageField && last.rPr === rPr && last.linkId === linkId)
    last.text += before + text;
  else
    pieces.push({
      text: before + text,
      rPr,
      ...(linkId ? { linkId } : {}),
      ...(pageField ? { pageField } : {}),
    });
}

function readField(reader: Reader, token: string) {
  if (token.startsWith("<w:instrText")) {
    const field = reader.fields.at(-1);
    if (field) field.instr += token.replace(/<[^>]*>/g, "");
    return;
  }
  const simple = /^<w:fldSimple\b[^>]*\bw:instr=(["'])([\s\S]*?)\1/.exec(token)?.[2];
  const type = /w:fldCharType="(\w+)"/.exec(token)?.[1];
  if (type === "begin") reader.fields.push({ instr: "", result: false });
  else if (simple !== undefined && !token.endsWith("/>")) {
    reader.fields.push({ instr: simple, result: true, token: pageFieldToken(simple) });
  } else if (type === "separate") {
    const field = reader.fields.at(-1);
    if (field) Object.assign(field, { result: true, token: pageFieldToken(field.instr) });
  } else if (type === "end" || token === "</w:fldSimple>") {
    const field = reader.fields.at(-1);
    const closed = field?.result ? field.token : pageFieldToken(field?.instr ?? "");
    if (field && closed && !field.shown) {
      // A field that saved no result still shows its number.
      Object.assign(field, { result: true, token: closed });
      push(reader, "1");
    }
    reader.fields.pop();
  }
}

/** An external link by its relationship, else the bookmark `w:anchor` names (#3417). */
function linkOf(token: string): string | undefined {
  const id = /\br:id="([^"]+)"/.exec(token)?.[1];
  if (id) return id;
  const anchor = /\bw:anchor=(["'])(.*?)\1/.exec(token)?.[2];
  return anchor ? `#${anchor}` : undefined;
}

/** Run boundaries, table depth and the separator the next text starts with. */
function readStructure(reader: Reader, token: string, rPr = "", end = "") {
  if (token.startsWith("<w:hyperlink")) reader.linkId = linkOf(token);
  else if (token === "</w:hyperlink>") reader.linkId = undefined;
  else if (token.startsWith("<w:rPr")) reader.rPr = rPr;
  else if (token.startsWith("<w:tbl")) reader.tables++;
  else if (token === "</w:tbl>") reader.tables--;
  else if (/^<w:r[\s>]/.test(token)) reader.rPr = "";
  else if (end) reader.pending = end === "p" && reader.tables ? " " : (ENDS[end] ?? "");
}

/** The text of a footnote or endnote with its lines and table cells kept apart (#2592). */
export function notePieces(xml: string): NotePiece[] {
  const reader: Reader = { pieces: [], rPr: "", pending: "", tables: 0, fields: [] };
  for (const [token, properties, text, mark, end] of xml.matchAll(TOKEN)) {
    if (text !== undefined) push(reader, decodeXmlTextWithCdata(text));
    else if (mark) push(reader, mark === "tab" ? "\t" : "\n");
    else if (/^<\/?w:(?:fld|instr)/.test(token)) readField(reader, token);
    else readStructure(reader, token, properties, end);
  }
  return reader.pieces;
}

/** Writes the page numbers of the page that carries the notes into their field runs (#3416). */
export function noteOnPage(
  note: DocxFootnote,
  pageNumber: number,
  totalPages: number,
  format?: string,
): DocxFootnote {
  type FieldRun = DocxRun & { pageField?: string };
  const runs = note.runs as FieldRun[] | undefined;
  if (!runs?.some((run) => run.pageField)) return note;
  return {
    ...note,
    runs: runs.map((run) =>
      run.pageField
        ? {
            ...run,
            text: expandHeaderFooterTemplate(run.pageField, pageNumber, totalPages, format),
          }
        : run,
    ),
  };
}
