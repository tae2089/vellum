import { attachmentFields } from "./pdf-attachment-values.js";
import { checkPdfDataLimit, type PdfDataBudget } from "./pdf-data-limits.js";
import { unfilterPngRows } from "./pdf-png-predictor.js";

type Dictionary = ReadonlyMap<string, string>;
type EmitEntry = (id: number, type: number, field2: number, field3: number) => void;

export const MAX_XREF_ROWS = 1_048_576;

function integer(token: string | undefined): number {
  if (!token || !/^\+?\d+$/.test(token)) return -1;
  const value = Number(token);
  return Number.isSafeInteger(value) ? value : -1;
}

function integers(value: string | undefined): number[] {
  if (!value?.startsWith("[") || !value.endsWith("]")) return [];
  const numbers: number[] = [];
  for (const [token] of value.slice(1, -1).matchAll(/[^\s\0]+/g)) {
    const n = integer(token);
    if (n < 0) return [];
    numbers.push(n);
  }
  return numbers;
}

function layout(dict: Dictionary) {
  const size = integer(dict.get("Size"));
  const widths = integers(dict.get("W"));
  const index = dict.has("Index") ? integers(dict.get("Index")) : [0, size];
  if (size < 1 || widths.length !== 3 || !index.length || index.length % 2) return null;
  const stride = widths[0] + widths[1] + widths[2];
  if (!stride) return null;
  let end = 0;
  let rows = 0;
  for (let i = 0; i < index.length; i += 2) {
    const start = index[i];
    const count = index[i + 1];
    if (start < end || !count || start + count > size) return null;
    end = start + count;
    rows += count;
  }
  return { size, widths, index, stride, rows };
}

function single(value: string | undefined) {
  return value?.startsWith("[") && value.endsWith("]") ? value.slice(1, -1).trim() : value;
}

function decode(dict: Dictionary, raw: Uint8Array, budget: PdfDataBudget) {
  const filter = single(dict.get("Filter"));
  if (filter === undefined || filter === "null") return budget.decode(raw, false);
  if (filter !== "/FlateDecode" && filter !== "/Fl") return null;
  const parms = single(dict.get("DecodeParms"));
  if (!parms || parms === "null") return budget.decode(raw, true);
  if (!parms.startsWith("<<") || !parms.endsWith(">>")) return null;
  const fields = attachmentFields(parms);
  const predictor = integer(fields.get("Predictor") ?? "1");
  if (predictor === 1) return budget.decode(raw, true);
  if (predictor < 10 || predictor > 15) return null;
  return decodePngRows(fields, raw, budget);
}

function decodePngRows(fields: Dictionary, raw: Uint8Array, budget: PdfDataBudget) {
  // PNG filter bytes count towards the shared inflation budget, but are
  // removed before comparing the resulting byte count with /W and /Index.
  const columns = integer(fields.get("Columns") ?? "1");
  const colors = integer(fields.get("Colors") ?? "1");
  const bits = integer(fields.get("BitsPerComponent") ?? "8");
  if (columns < 1 || colors < 1 || bits !== 8) return null;
  const bytes = budget.decode(raw, true);
  const width = columns * colors + 1;
  if (!bytes?.length || bytes.length % width) return null;
  return unfilterPngRows(bytes, columns, bytes.length / width, colors);
}

function unsigned(bytes: Uint8Array, start: number, width: number) {
  let value = 0;
  for (let i = start; i < start + width; ++i) value = value * 256 + bytes[i];
  return value;
}

function valid(type: number, second: number, third: number, size: number) {
  if (!Number.isSafeInteger(second) || !Number.isSafeInteger(third)) return false;
  if (type === 2) return second > 0 && second < size;
  return (type === 0 || type === 1) && third <= 65535;
}

/** Read an already delimited cross-reference stream, without resolving or following /Prev. */
export function readXrefStream(
  dict: Dictionary,
  raw: Uint8Array,
  budget: PdfDataBudget,
  emit: EmitEntry,
): boolean {
  if (dict.get("Type") !== "/XRef") return false;
  const info = layout(dict);
  if (!info) return false;
  const { size, widths, index, stride, rows } = info;
  checkPdfDataLimit("xref-rows", rows, MAX_XREF_ROWS);
  const bytes = decode(dict, raw, budget);
  if (!bytes || bytes.length !== rows * stride) return false;
  const [a, b, c] = widths;

  // Validate before emitting any revision entries. A second pass avoids an
  // additional array of row objects and never inflates the stream twice.
  for (let pos = 0; pos < bytes.length; pos += stride) {
    const type = a ? unsigned(bytes, pos, a) : 1;
    const second = unsigned(bytes, pos + a, b);
    const third = unsigned(bytes, pos + a + b, c);
    if (!valid(type, second, third, size)) return false;
  }
  let pos = 0;
  for (let i = 0; i < index.length; i += 2) {
    const end = index[i] + index[i + 1];
    for (let id = index[i]; id < end; ++id) {
      const type = a ? unsigned(bytes, pos, a) : 1;
      emit(id, type, unsigned(bytes, pos + a, b), unsigned(bytes, pos + a + b, c));
      pos += stride;
    }
  }
  return true;
}
