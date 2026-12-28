const textDecoder = new TextDecoder();
const RAW_TYPES = ["n", "s", "b", "str", "inlineStr", "d", "e"] as const;
const colLetterCache: string[] = [];

function colLetters(col: number): string {
  const cached = colLetterCache[col];
  if (cached !== undefined) return cached;
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  if (col < 16_384) colLetterCache[col] = out;
  return out;
}

interface BinSheetMeta extends Record<string, unknown> {
  visibleCellCount: number;
  hiddenCellCount: number;
  cellExtras?: Record<string, Record<string, unknown>>;
}

interface BinMediaEntry {
  path: string;
  offset: number;
  length: number;
}

interface BinOkMeta {
  ok: true;
  title: string;
  themeSlots?: string[];
  hiddenSummary: Record<string, unknown>;
  sharedStrings?: string[];
  warnings?: string[];
  mediaEntries?: BinMediaEntry[];
  styles: Array<Record<string, unknown>>;
  runsTable: Array<Array<Record<string, unknown>>>;
  sheets: BinSheetMeta[];
}

interface BinErrMeta {
  ok: false;
  code: string;
  message: string;
}

export type DecodedXlsxEnvelope =
  { ok: true; workbook: Record<string, unknown> } | { ok: false; code: string; message: string };

const FILL_TEXT_FLAG = 1 << 12;

/** The fill character comes right after the value; its place is the upper half of the flags. */
function readFillText(flags: number, pool: string, charOffset: number) {
  return { at: flags >>> 16, ch: String.fromCodePoint(pool.codePointAt(charOffset) ?? 32) };
}

function decodeCellAt(
  view: DataView,
  pos: number,
  pool: string,
  styles: Array<Record<string, unknown>>,
  runsTable: Array<Array<Record<string, unknown>>>,
): Record<string, unknown> {
  const row = view.getUint32(pos, true);
  const col = view.getUint32(pos + 4, true);
  const flags = view.getUint32(pos + 8, true);
  const styleIdx = view.getInt32(pos + 12, true);
  const ssIdx = view.getInt32(pos + 16, true);
  const valOff = view.getUint32(pos + 20, true);
  const valLen = view.getUint32(pos + 24, true);
  const fOff = view.getUint32(pos + 28, true);
  const fLen = view.getUint32(pos + 32, true);
  const runsIdx = view.getInt32(pos + 36, true);
  const rawNum = view.getFloat64(pos + 40, true);

  const baseStyle = styleIdx >= 0 ? styles[styleIdx] : undefined;
  const cell: Record<string, unknown> = baseStyle ? { ...baseStyle } : {};
  cell.row = row;
  cell.col = col;
  cell.ref = `${colLetters(col)}${row + 1}`;
  cell.value = valLen > 0 ? pool.slice(valOff, valOff + valLen) : "";
  cell.rawType = RAW_TYPES[flags & 7] ?? "n";
  cell.hasCachedValue = (flags & (1 << 3)) !== 0;
  if ((flags & (1 << 4)) !== 0) cell.generalFormat = true;
  if ((flags & (1 << 5)) !== 0) cell.noRowFit = true;
  if ((flags & (1 << 6)) !== 0) cell.checkbox = true;
  if ((flags & (1 << 7)) !== 0) cell.rawNumericValue = rawNum;
  if ((flags & (1 << 8)) !== 0 && ssIdx >= 0) cell.sharedStringIndex = ssIdx;
  if ((flags & (1 << 9)) !== 0 && fLen > 0) cell.formula = pool.slice(fOff, fOff + fLen);
  if ((flags & (1 << 11)) !== 0 && runsIdx >= 0) cell.runs = runsTable[runsIdx];
  if ((flags & FILL_TEXT_FLAG) !== 0) cell.fillText = readFillText(flags, pool, valOff + valLen);
  return cell;
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function applyOptionalCellFlags(
  cell: Record<string, unknown>,
  flags: number,
  ssIdx: number,
  valEnd: number,
  fOff: number,
  fLen: number,
  runsIdx: number,
  rawNum: number,
  pool: string,
  runsTable: Array<Array<Record<string, unknown>>>,
): void {
  if ((flags & 16) !== 0) cell.generalFormat = true;
  if ((flags & 32) !== 0) cell.noRowFit = true;
  if ((flags & 64) !== 0) cell.checkbox = true;
  if ((flags & 128) !== 0) cell.rawNumericValue = rawNum;
  if ((flags & 256) !== 0 && ssIdx >= 0) cell.sharedStringIndex = ssIdx;
  if ((flags & 512) !== 0 && fLen > 0) cell.formula = pool.slice(fOff, fOff + fLen);
  if ((flags & 2048) !== 0 && runsIdx >= 0) cell.runs = runsTable[runsIdx];
  if ((flags & FILL_TEXT_FLAG) !== 0) cell.fillText = readFillText(flags, pool, valEnd);
}

function decodeCellBatchAligned(
  bytes: Uint8Array,
  offset: number,
  count: number,
  pool: string,
  styles: Array<Record<string, unknown>>,
  runsTable: Array<Array<Record<string, unknown>>>,
  useMaps: boolean,
): {
  cells: Record<string, Record<string, unknown>> | Map<string, Record<string, unknown>>;
  nextOffset: number;
} {
  const byteStart = bytes.byteOffset + offset;
  const u32 = new Uint32Array(bytes.buffer, byteStart, count * 12);
  const i32 = new Int32Array(bytes.buffer, byteStart, count * 12);
  const f64 = new Float64Array(bytes.buffer, byteStart, count * 6);
  const mapCells = useMaps ? new Map<string, Record<string, unknown>>() : null;
  const objCells = useMaps ? null : ({} as Record<string, Record<string, unknown>>);

  let prevRow = -1;
  let rowPlusOneStr = "";
  let rowPrefix = "";

  for (let i = 0; i < count; i++) {
    const u = i * 12;
    const row = u32[u] as number;
    const col = u32[u + 1] as number;
    const flags = u32[u + 2] as number;
    const styleIdx = i32[u + 3] as number;
    const valOff = u32[u + 5] as number;
    const valLen = u32[u + 6] as number;

    if (row !== prevRow) {
      prevRow = row;
      rowPlusOneStr = String(row + 1);
      rowPrefix = `${row}:`;
    }

    const baseStyle = styleIdx >= 0 ? styles[styleIdx] : undefined;
    const cell: Record<string, unknown> = baseStyle ? { ...baseStyle } : {};
    cell.row = row;
    cell.col = col;
    cell.ref = colLetters(col) + rowPlusOneStr;
    cell.value = valLen > 0 ? pool.slice(valOff, valOff + valLen) : "";
    cell.rawType = RAW_TYPES[flags & 7] ?? "n";
    cell.hasCachedValue = (flags & 8) !== 0;
    if ((flags & 0x1bf0) !== 0) {
      applyOptionalCellFlags(
        cell,
        flags,
        i32[u + 4] as number,
        valOff + valLen,
        u32[u + 7] as number,
        u32[u + 8] as number,
        i32[u + 9] as number,
        f64[i * 6 + 5] as number,
        pool,
        runsTable,
      );
    }

    const key = rowPrefix + String(col);
    if (mapCells) mapCells.set(key, cell);
    else (objCells as Record<string, Record<string, unknown>>)[key] = cell;
  }

  return {
    cells: mapCells ?? (objCells as Record<string, Record<string, unknown>>),
    nextOffset: offset + count * 48,
  };
}

function decodeCellBatch(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  count: number,
  pool: string,
  styles: Array<Record<string, unknown>>,
  runsTable: Array<Array<Record<string, unknown>>>,
  useMaps: boolean,
): {
  cells: Record<string, Record<string, unknown>> | Map<string, Record<string, unknown>>;
  nextOffset: number;
} {
  if (IS_LITTLE_ENDIAN && count > 0 && (bytes.byteOffset + offset) % 8 === 0) {
    return decodeCellBatchAligned(bytes, offset, count, pool, styles, runsTable, useMaps);
  }
  let pos = offset;
  if (useMaps) {
    const cells = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < count; i++) {
      const cell = decodeCellAt(view, pos, pool, styles, runsTable);
      cells.set(`${cell.row}:${cell.col}`, cell);
      pos += 48;
    }
    return { cells, nextOffset: pos };
  }
  const cells: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < count; i++) {
    const cell = decodeCellAt(view, pos, pool, styles, runsTable);
    cells[`${cell.row}:${cell.col}`] = cell;
    pos += 48;
  }
  return { cells, nextOffset: pos };
}

function applyCellExtras(
  cells: Record<string, Record<string, unknown>> | Map<string, Record<string, unknown>>,
  cellExtras: Record<string, Record<string, unknown>> | undefined,
): void {
  if (!cellExtras) return;
  if (cells instanceof Map) {
    for (const [key, extra] of Object.entries(cellExtras)) {
      const cell = cells.get(key);
      if (cell) Object.assign(cell, extra);
    }
    return;
  }
  for (const [key, extra] of Object.entries(cellExtras)) {
    const cell = cells[key];
    if (cell) Object.assign(cell, extra);
  }
}

function decodeMediaMap(
  bytes: Uint8Array,
  baseOffset: number,
  entries: BinMediaEntry[] | undefined,
): Map<string, Uint8Array> | undefined {
  if (!entries || entries.length === 0) return undefined;
  const media = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const start = baseOffset + entry.offset;
    const end = start + entry.length;
    if (end <= bytes.byteLength) {
      media.set(entry.path, bytes.slice(start, end));
    }
  }
  return media.size > 0 ? media : undefined;
}

/**
 * Decodes a `VXW1` binary frame produced by `_vellum_rs_parse_xlsx_workbook_bin` directly
 * from a Uint8Array slice (typically a view into WASM linear memory).
 */
export function decodeXlsxWorkbookBinary(
  bytes: Uint8Array,
  useMaps = false,
): DecodedXlsxEnvelope | null {
  if (bytes.byteLength < 12) return null;
  if (bytes[0] !== 0x56 || bytes[1] !== 0x58 || bytes[2] !== 0x57 || bytes[3] !== 0x31) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(4, true);
  const strLen = view.getUint32(8, true);
  const metaEnd = 12 + metaLen;
  const strEnd = metaEnd + strLen;
  if (strEnd > bytes.byteLength) return null;

  const meta = JSON.parse(textDecoder.decode(bytes.subarray(12, metaEnd))) as
    | BinOkMeta
    | BinErrMeta;
  if (!meta.ok) {
    return { ok: false, code: meta.code, message: meta.message };
  }

  const pool = strLen > 0 ? textDecoder.decode(bytes.subarray(metaEnd, strEnd)) : "";
  const pad = (8 - (strEnd % 8)) % 8;
  let cursor = strEnd + pad;

  const sheets: Array<Record<string, unknown>> = [];
  for (const shMeta of meta.sheets) {
    const { visibleCellCount, hiddenCellCount, cellExtras, ...rest } = shMeta;
    const vis = decodeCellBatch(
      bytes,
      view,
      cursor,
      visibleCellCount,
      pool,
      meta.styles,
      meta.runsTable,
      useMaps,
    );
    cursor = vis.nextOffset;
    applyCellExtras(vis.cells, cellExtras);
    const sheetObj: Record<string, unknown> = { ...rest, cells: vis.cells };
    if (hiddenCellCount > 0) {
      const hid = decodeCellBatch(
        bytes,
        view,
        cursor,
        hiddenCellCount,
        pool,
        meta.styles,
        meta.runsTable,
        useMaps,
      );
      cursor = hid.nextOffset;
      sheetObj.hiddenCells = hid.cells;
    }
    sheets.push(sheetObj);
  }

  const workbook: Record<string, unknown> = {
    title: meta.title,
    themeSlots: meta.themeSlots,
    sheets,
    hiddenSummary: meta.hiddenSummary,
  };
  if (meta.sharedStrings) workbook.sharedStrings = meta.sharedStrings;
  const media = decodeMediaMap(bytes, cursor, meta.mediaEntries);
  if (media) workbook.media = media;
  if (meta.warnings) workbook.warnings = meta.warnings;
  return { ok: true, workbook };
}
