import { decodeXmlTextWithCdata } from "../docx-xml-utils.js";

/** A stretch of note text with the `w:rPr` of the run it came from. */
export interface NotePiece {
  text: string;
  rPr: string;
  /** `r:id` of the hyperlink around the text. */
  linkId?: string;
}

const TOKEN =
  /<w:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/w:pPr>)|<w:rPr\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:rPr>)|<w:r[\s>]|<w:t\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:t>)|<w:(br|cr|tab)\b[^>]*>|<\/w:(p|tc|tr)>|<w:tbl[\s>]|<\/w:tbl>|<w:hyperlink\b[^>]*>|<\/w:hyperlink>/g;

const ENDS: Record<string, string> = { p: "\n", tc: " | ", tr: "\n" };

interface Reader {
  pieces: NotePiece[];
  rPr: string;
  pending: string;
  tables: number;
  linkId?: string;
}

function push(reader: Reader, text: string) {
  if (!text) return;
  const { pieces, rPr, linkId } = reader;
  const before = pieces.length ? reader.pending : "";
  reader.pending = "";
  const last = pieces.at(-1);
  if (last && last.rPr === rPr && last.linkId === linkId) last.text += before + text;
  else pieces.push({ text: before + text, rPr, ...(linkId ? { linkId } : {}) });
}

/** Run boundaries, table depth and the separator the next text starts with. */
function readStructure(reader: Reader, token: string, rPr = "", end = "") {
  if (token.startsWith("<w:hyperlink")) reader.linkId = /\br:id="([^"]+)"/.exec(token)?.[1];
  else if (token === "</w:hyperlink>") reader.linkId = undefined;
  else if (token.startsWith("<w:rPr")) reader.rPr = rPr;
  else if (token.startsWith("<w:tbl")) reader.tables++;
  else if (token === "</w:tbl>") reader.tables--;
  else if (/^<w:r[\s>]/.test(token)) reader.rPr = "";
  else if (end) reader.pending = end === "p" && reader.tables ? " " : (ENDS[end] ?? "");
}

/** The text of a footnote or endnote with its lines and table cells kept apart (#2592). */
export function notePieces(xml: string): NotePiece[] {
  const reader: Reader = { pieces: [], rPr: "", pending: "", tables: 0 };
  for (const [token, properties, text, mark, end] of xml.matchAll(TOKEN)) {
    if (text !== undefined) push(reader, decodeXmlTextWithCdata(text));
    else if (mark) push(reader, mark === "tab" ? "\t" : "\n");
    else readStructure(reader, token, properties, end);
  }
  return reader.pieces;
}
