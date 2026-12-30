import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { type CfbfDirEntry, isCfbfMagic } from "./cfbf-reader.js";

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const NOSTREAM = 0xffffffff;
const MAX_CHAIN_STEPS = 500_000;
const MAX_COALESCE_BYTES = 4 * 1024 * 1024;
const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });

export interface CfbfStreamDocument {
  entries: CfbfDirEntry[];
  sectorSize: number;
  miniSectorSize: number;
  miniSectorCutoff: number;
  readStream(entry: CfbfDirEntry, maxBytes?: number): Promise<Uint8Array>;
}

function sectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

function followChain(startSector: number, table: readonly number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  let cur = startSector;
  while (
    cur !== ENDOFCHAIN &&
    cur !== FREESECT &&
    cur < table.length &&
    out.length < MAX_CHAIN_STEPS
  ) {
    if (seen.has(cur)) break;
    seen.add(cur);
    out.push(cur);
    cur = table[cur] ?? ENDOFCHAIN;
  }
  return out;
}

async function readCoalescedSectors(
  source: RandomAccessSource,
  chain: readonly number[],
  sectorSize: number,
  maxBytes: number,
): Promise<Uint8Array> {
  const targetLen = Math.min(maxBytes, chain.length * sectorSize);
  const out = new Uint8Array(targetLen);
  let pos = 0;
  let i = 0;
  while (i < chain.length && pos < targetLen) {
    const startSid = chain[i];
    if (startSid === undefined) break;
    let endSid = startSid;
    let j = i + 1;
    while (j < chain.length) {
      const next = chain[j];
      if (next !== endSid + 1 || (j - i + 1) * sectorSize > MAX_COALESCE_BYTES) break;
      endSid = next;
      j++;
    }
    const off = sectorOffset(startSid, sectorSize);
    if (off >= source.size) break;
    const rawLen = Math.min((j - i) * sectorSize, source.size - off, targetLen - pos);
    const chunk = await source.readSlice(off, rawLen);
    out.set(chunk.subarray(0, Math.min(chunk.byteLength, targetLen - pos)), pos);
    pos += Math.min(chunk.byteLength, targetLen - pos);
    i = j;
  }
  return out.subarray(0, pos);
}

async function readDifatSectorIds(
  source: RandomAccessSource,
  view: DataView,
  sectorSize: number,
  numFatSectors: number,
): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < 109 && ids.length < numFatSectors; i++) {
    const id = view.getUint32(76 + i * 4, true);
    if (id !== FREESECT) ids.push(id);
  }
  let difatSector = view.getUint32(68, true);
  let remaining = view.getUint32(72, true);
  const perSector = sectorSize / 4;
  const seen = new Set<number>();
  while (
    difatSector !== ENDOFCHAIN &&
    difatSector !== FREESECT &&
    remaining > 0 &&
    ids.length < numFatSectors
  ) {
    if (seen.has(difatSector)) break;
    seen.add(difatSector);
    const off = sectorOffset(difatSector, sectorSize);
    if (off + sectorSize > source.size) break;
    const raw = await source.readSlice(off, sectorSize);
    const rv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0; i < perSector - 1 && ids.length < numFatSectors; i++) {
      const id = rv.getUint32(i * 4, true);
      if (id !== FREESECT) ids.push(id);
    }
    difatSector = rv.getUint32((perSector - 1) * 4, true);
    remaining -= 1;
  }
  return ids;
}

async function readFatTable(
  source: RandomAccessSource,
  view: DataView,
  sectorSize: number,
): Promise<number[]> {
  const fatIds = await readDifatSectorIds(source, view, sectorSize, view.getUint32(44, true));
  const raw = await readCoalescedSectors(source, fatIds, sectorSize, fatIds.length * sectorSize);
  const rv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const fat: number[] = [];
  for (let i = 0; i + 4 <= raw.byteLength; i += 4) fat.push(rv.getUint32(i, true));
  return fat;
}

function parseDirectoryEntries(rawDir: Uint8Array, isV4: boolean): CfbfDirEntry[] {
  const view = new DataView(rawDir.buffer, rawDir.byteOffset, rawDir.byteLength);
  const count = Math.floor(rawDir.byteLength / 128);
  const entries: CfbfDirEntry[] = [];
  for (let i = 0; i < count; i++) {
    const base = i * 128;
    const nameLen = view.getUint16(base + 64, true);
    const type = rawDir[base + 66] ?? 0;
    if (type === 0) {
      entries.push({
        index: i,
        name: "",
        type: 0,
        leftId: NOSTREAM,
        rightId: NOSTREAM,
        childId: NOSTREAM,
        startSector: ENDOFCHAIN,
        size: 0,
        path: "",
      });
      continue;
    }
    const cleanLen = nameLen >= 2 ? Math.min(62, nameLen - 2) : 0;
    const name = utf16Decoder.decode(rawDir.subarray(base, base + cleanLen));
    const lowSize = view.getUint32(base + 120, true);
    const highSize = isV4 ? view.getUint32(base + 124, true) : 0;
    entries.push({
      index: i,
      name,
      type,
      leftId: view.getUint32(base + 68, true),
      rightId: view.getUint32(base + 72, true),
      childId: view.getUint32(base + 76, true),
      startSector: view.getUint32(base + 116, true),
      size: highSize * 0x100000000 + lowSize,
      path: "",
    });
  }
  return entries;
}

function populatePaths(entries: CfbfDirEntry[]): void {
  const visited = new Set<number>();
  const pending: Array<{ id: number; prefix: string }> = [];
  const root = entries[0];
  if (root && root.type === 5 && root.childId !== NOSTREAM) {
    pending.push({ id: root.childId, prefix: "" });
  }
  while (pending.length > 0) {
    const item = pending.pop();
    if (!item || item.id === NOSTREAM || item.id >= entries.length || visited.has(item.id)) {
      continue;
    }
    visited.add(item.id);
    const entry = entries[item.id];
    if (!entry || entry.type === 0) continue;
    entry.path = item.prefix ? `${item.prefix}/${entry.name}` : entry.name;
    if (entry.leftId !== NOSTREAM) pending.push({ id: entry.leftId, prefix: item.prefix });
    if (entry.rightId !== NOSTREAM) pending.push({ id: entry.rightId, prefix: item.prefix });
    if (entry.type === 1 && entry.childId !== NOSTREAM) {
      pending.push({ id: entry.childId, prefix: entry.path });
    }
  }
}

function readMiniStreamSlices(
  ms: { miniFat: number[]; miniStream: Uint8Array },
  entry: CfbfDirEntry,
  miniSectorSize: number,
): Uint8Array {
  const chain = followChain(entry.startSector, ms.miniFat);
  const out = new Uint8Array(entry.size);
  let pos = 0;
  for (const sid of chain) {
    if (pos >= entry.size) break;
    const off = sid * miniSectorSize;
    if (off >= ms.miniStream.byteLength) break;
    const len = Math.min(miniSectorSize, ms.miniStream.byteLength - off, entry.size - pos);
    out.set(ms.miniStream.subarray(off, off + len), pos);
    pos += len;
  }
  return out.subarray(0, pos);
}

/**
 * Opens an OLE2 CFBF compound document from a `RandomAccessSource` reading only its header,
 * FAT/MiniFAT tables, and Directory entries without loading stream payloads (#3973, #3989).
 */
export async function openCfbfStream(source: RandomAccessSource): Promise<CfbfStreamDocument> {
  if (source.size < 512) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid OLE2/CFBF header: file too small.");
  }
  const header = await source.readSlice(0, 512);
  if (!isCfbfMagic(header)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid OLE2/CFBF signature.");
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const sectorShift = view.getUint16(30, true);
  const miniSectorShift = view.getUint16(32, true);
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstMiniFat = view.getUint32(60, true);
  const numMiniFat = view.getUint32(64, true);
  const rawCutoff = view.getUint32(56, true);
  const miniSectorCutoff =
    firstMiniFat === ENDOFCHAIN || firstMiniFat === FREESECT || numMiniFat === 0
      ? 0
      : rawCutoff || 4096;
  const isV4 = view.getUint16(26, true) === 4;

  const fat = await readFatTable(source, view, sectorSize);
  const firstDir = view.getUint32(48, true);
  const dirChain = followChain(firstDir, fat);
  const rawDir = await readCoalescedSectors(
    source,
    dirChain,
    sectorSize,
    dirChain.length * sectorSize,
  );
  const entries = parseDirectoryEntries(rawDir, isV4);
  populatePaths(entries);

  let miniFat: number[] | null = null;
  let miniStream: Uint8Array | null = null;

  const ensureMiniStream = async () => {
    if (miniFat && miniStream) return { miniFat, miniStream };
    if (firstMiniFat === ENDOFCHAIN || firstMiniFat === FREESECT || numMiniFat === 0) {
      miniFat = [];
      miniStream = new Uint8Array(0);
      return { miniFat, miniStream };
    }
    const mfChain = followChain(firstMiniFat, fat);
    const mfRaw = await readCoalescedSectors(
      source,
      mfChain,
      sectorSize,
      mfChain.length * sectorSize,
    );
    const mfv = new DataView(mfRaw.buffer, mfRaw.byteOffset, mfRaw.byteLength);
    miniFat = [];
    for (let i = 0; i + 4 <= mfRaw.byteLength; i += 4) miniFat.push(mfv.getUint32(i, true));
    const root = entries[0];
    if (root && root.type === 5 && root.size > 0 && root.size <= 32 * 1024 * 1024) {
      const rootChain = followChain(root.startSector, fat);
      miniStream = await readCoalescedSectors(source, rootChain, sectorSize, root.size);
    } else {
      miniStream = new Uint8Array(0);
    }
    return { miniFat, miniStream };
  };

  const readStream = async (entry: CfbfDirEntry, maxBytes?: number): Promise<Uint8Array> => {
    if (entry.size === 0) return new Uint8Array(0);
    if (maxBytes !== undefined && entry.size > maxBytes) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `OLE2 stream "${entry.path || entry.name}" (${entry.size} bytes) exceeds budget (${maxBytes} bytes).`,
        { details: { sizeBytes: entry.size, maxDocumentBytes: maxBytes } },
      );
    }
    if (entry.size < miniSectorCutoff && entry.type !== 5) {
      return readMiniStreamSlices(await ensureMiniStream(), entry, miniSectorSize);
    }
    const chain = followChain(entry.startSector, fat);
    return readCoalescedSectors(source, chain, sectorSize, entry.size);
  };

  return { entries, sectorSize, miniSectorSize, miniSectorCutoff, readStream };
}
