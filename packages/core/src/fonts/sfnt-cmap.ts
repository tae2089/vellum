// Shared by PDF font substitution and DOCX export. Unicode cmap formats 4 and 12
// store disjoint, ordered ranges. Only enumerate code points the caller needs.
interface UnicodeRange {
  min: number;
  max: number;
}

function resolveFormat4Gid(
  view: DataView,
  cp: number,
  startCode: number,
  idDelta: number,
  rangeOff: number,
  rangePtr: number,
): number {
  if (rangeOff === 0) return (cp + idDelta) & 0xffff;
  const ptr = rangePtr + rangeOff + (cp - startCode) * 2;
  if (ptr + 2 > view.byteLength) return 0;
  const raw = view.getUint16(ptr, false);
  return raw === 0 ? 0 : (raw + idDelta) & 0xffff;
}

function parseCmapFormat4(
  view: DataView,
  base: number,
  map: Map<number, number>,
  range: UnicodeRange,
): void {
  const length = view.getUint16(base + 2, false);
  if (base + length > view.byteLength || length < 16) return;
  const segCountX2 = view.getUint16(base + 6, false);
  const segCount = segCountX2 >> 1;
  const endCodesOff = base + 14;
  const startCodesOff = endCodesOff + segCountX2 + 2;
  const idDeltasOff = startCodesOff + segCountX2;
  const idRangeOffsOff = idDeltasOff + segCountX2;
  if (idRangeOffsOff + segCountX2 > base + length) return;
  const subtable = new DataView(view.buffer, view.byteOffset, base + length);

  let previous = -1;
  for (let s = 0; s < segCount; s++) {
    const endCode = view.getUint16(endCodesOff + s * 2, false);
    const startCode = view.getUint16(startCodesOff + s * 2, false);
    const idDelta = view.getInt16(idDeltasOff + s * 2, false);
    const rangePtr = idRangeOffsOff + s * 2;
    const rangeOff = view.getUint16(rangePtr, false);
    if (startCode === 0xffff) break;
    if (startCode <= previous || endCode < startCode) break;
    previous = endCode;
    for (let cp = Math.max(startCode, range.min); cp <= Math.min(range.max, endCode); cp++) {
      const gid = resolveFormat4Gid(subtable, cp, startCode, idDelta, rangeOff, rangePtr);
      if (gid > 0) map.set(cp, gid);
    }
  }
}

function parseCmapFormat12(
  view: DataView,
  base: number,
  map: Map<number, number>,
  range: UnicodeRange,
): void {
  if (base + 16 > view.byteLength) return;
  const length = view.getUint32(base + 4, false);
  if (length < 16 || base + length > view.byteLength) return;
  const nGroups = view.getUint32(base + 12, false);
  const maxGroups = Math.min(nGroups, 65536);
  let previous = -1;
  for (let i = 0; i < maxGroups; i++) {
    const rec = base + 16 + i * 12;
    if (rec + 12 > base + length) break;
    const startChar = view.getUint32(rec, false);
    const endChar = view.getUint32(rec + 4, false);
    const startGid = view.getUint32(rec + 8, false);
    if (startChar <= previous || endChar < startChar) break;
    previous = endChar;
    const limit = Math.min(range.max, endChar, startChar + 65535);
    for (let cp = Math.max(range.min, startChar); cp <= limit; cp++) {
      const gid = startGid + (cp - startChar);
      if (gid > 0 && gid <= 0xffff) map.set(cp, gid);
    }
  }
}

function cmapEncodingRank(platformId: number, encodingId: number): number {
  if (platformId === 3 && encodingId === 10) return 4;
  if (platformId === 0 && encodingId === 4) return 3;
  if (platformId === 3 && encodingId === 1) return 2;
  if (platformId === 0 && encodingId === 3) return 1;
  return -1;
}

export function parseCmapTable(
  view: DataView,
  table: { offset: number; length: number },
  range: UnicodeRange = { min: 0, max: 0x10ffff },
): Map<number, number> {
  const map = new Map<number, number>();
  if (table.offset + 4 > view.byteLength) return map;
  if (table.offset + table.length > view.byteLength || table.length < 4) return map;
  view = new DataView(view.buffer, view.byteOffset, table.offset + table.length);
  const numSub = view.getUint16(table.offset + 2, false);
  let bestOff = -1;
  let bestRank = -1;
  for (let i = 0; i < numSub; i++) {
    const rec = table.offset + 4 + i * 8;
    if (rec + 8 > view.byteLength) break;
    const rank = cmapEncodingRank(view.getUint16(rec, false), view.getUint16(rec + 2, false));
    const subOff = table.offset + view.getUint32(rec + 4, false);
    if (rank > bestRank && subOff + 4 <= view.byteLength) {
      bestRank = rank;
      bestOff = subOff;
    }
  }
  if (bestOff < 0) return map;
  const fmt = view.getUint16(bestOff, false);
  if (fmt === 12) parseCmapFormat12(view, bestOff, map, range);
  else if (fmt === 4) parseCmapFormat4(view, bestOff, map, range);
  return map;
}
