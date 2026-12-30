import { VellumError } from "../errors.js";

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const NOSTREAM = 0xffffffff;
const MAX_CHAIN_STEPS = 100_000;

export interface CfbfDirEntry {
  index: number;
  name: string;
  type: number; // 1=storage, 2=stream, 5=root
  leftId: number;
  rightId: number;
  childId: number;
  startSector: number;
  size: number;
  path: string;
}

export interface CfbfDocument {
  entries: CfbfDirEntry[];
  readStream(entry: CfbfDirEntry): Uint8Array;
}

const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });

export function isCfbfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

function sectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

function followChain(
  startSector: number,
  table: readonly number[],
  maxSteps = MAX_CHAIN_STEPS,
): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  let cur = startSector;
  while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < table.length && out.length < maxSteps) {
    if (seen.has(cur)) break;
    seen.add(cur);
    out.push(cur);
    cur = table[cur] ?? ENDOFCHAIN;
  }
  return out;
}

function collectDifatSectorIds(
  bytes: Uint8Array,
  view: DataView,
  sectorSize: number,
  numFatSectors: number,
): number[] {
  const ids: number[] = [];
  for (let i = 0; i < 109 && ids.length < numFatSectors; i++) {
    const id = view.getUint32(76 + i * 4, true);
    if (id !== FREESECT) ids.push(id);
  }
  let difatSector = view.getUint32(68, true);
  let remaining = view.getUint32(72, true);
  const perSector = sectorSize / 4;
  while (
    difatSector !== ENDOFCHAIN &&
    difatSector !== FREESECT &&
    remaining > 0 &&
    ids.length < numFatSectors
  ) {
    const off = sectorOffset(difatSector, sectorSize);
    if (off + sectorSize > bytes.length) break;
    for (let i = 0; i < perSector - 1 && ids.length < numFatSectors; i++) {
      const id = view.getUint32(off + i * 4, true);
      if (id !== FREESECT) ids.push(id);
    }
    difatSector = view.getUint32(off + (perSector - 1) * 4, true);
    remaining -= 1;
  }
  return ids;
}

function readFatTable(bytes: Uint8Array, view: DataView, sectorSize: number): number[] {
  const fatSectorIds = collectDifatSectorIds(bytes, view, sectorSize, view.getUint32(44, true));
  const perSector = sectorSize / 4;
  const fat: number[] = [];
  for (const sid of fatSectorIds) {
    const off = sectorOffset(sid, sectorSize);
    if (off + sectorSize > bytes.length) break;
    for (let i = 0; i < perSector; i++) fat.push(view.getUint32(off + i * 4, true));
  }
  return fat;
}

function readChainBytes(
  bytes: Uint8Array,
  chain: readonly number[],
  sectorSize: number,
  maxBytes?: number,
): Uint8Array {
  const total = maxBytes ?? chain.length * sectorSize;
  const out = new Uint8Array(Math.min(total, chain.length * sectorSize));
  let pos = 0;
  for (const sid of chain) {
    if (pos >= out.byteLength) break;
    const off = sectorOffset(sid, sectorSize);
    if (off >= bytes.length) break;
    const len = Math.min(sectorSize, bytes.length - off, out.byteLength - pos);
    out.set(bytes.subarray(off, off + len), pos);
    pos += len;
  }
  return out.subarray(0, pos);
}

function readMiniFatTable(
  bytes: Uint8Array,
  view: DataView,
  fat: readonly number[],
  sectorSize: number,
): number[] {
  const firstMiniFat = view.getUint32(60, true);
  const numMiniFat = view.getUint32(64, true);
  if (firstMiniFat === ENDOFCHAIN || firstMiniFat === FREESECT || numMiniFat === 0) return [];
  const raw = readChainBytes(bytes, followChain(firstMiniFat, fat), sectorSize);
  const rv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const out: number[] = [];
  for (let i = 0; i + 4 <= raw.byteLength; i += 4) out.push(rv.getUint32(i, true));
  return out;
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
    if (entry.childId !== NOSTREAM && entry.type === 1) {
      pending.push({ id: entry.childId, prefix: entry.path });
    }
  }
}

/** Parses an OLE2 CFBF (Compound File Binary Format) container used by Outlook `.msg` files (#734). */
export function parseCfbf(bytes: Uint8Array): CfbfDocument {
  if (bytes.byteLength < 512 || !isCfbfMagic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid OLE2 CFBF header signature.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = view.getUint16(30, true);
  const sectorSize = 1 << sectorShift;
  if (sectorSize !== 512 && sectorSize !== 4096) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Unsupported CFBF sector size: ${sectorSize}.`);
  }
  const miniSectorShift = view.getUint16(32, true);
  const miniSectorSize = 1 << miniSectorShift;
  const miniStreamCutoff = view.getUint32(56, true) || 4096;
  const firstDirSector = view.getUint32(48, true);

  const fat = readFatTable(bytes, view, sectorSize);
  const miniFat = readMiniFatTable(bytes, view, fat, sectorSize);
  const rawDir = readChainBytes(bytes, followChain(firstDirSector, fat), sectorSize);
  const entries = parseDirectoryEntries(rawDir, sectorSize === 4096);
  populatePaths(entries);

  const root = entries[0];
  const miniStream =
    root && root.type === 5 && root.size > 0
      ? readChainBytes(bytes, followChain(root.startSector, fat), sectorSize, root.size)
      : new Uint8Array(0);

  return {
    entries: entries.filter((e) => e.type !== 0 && e.path !== ""),
    readStream(entry: CfbfDirEntry): Uint8Array {
      if (entry.type !== 2 || entry.size <= 0) return new Uint8Array(0);
      if (entry.size < miniStreamCutoff && miniFat.length > 0 && miniStream.byteLength > 0) {
        const chain = followChain(entry.startSector, miniFat);
        const out = new Uint8Array(Math.min(entry.size, chain.length * miniSectorSize));
        let pos = 0;
        for (const sid of chain) {
          if (pos >= out.byteLength) break;
          const off = sid * miniSectorSize;
          if (off >= miniStream.byteLength) break;
          const len = Math.min(miniSectorSize, miniStream.byteLength - off, out.byteLength - pos);
          out.set(miniStream.subarray(off, off + len), pos);
          pos += len;
        }
        return out.subarray(0, pos);
      }
      return readChainBytes(bytes, followChain(entry.startSector, fat), sectorSize, entry.size);
    },
  };
}

/**
 * Classifies an OLE2 CFBF buffer by inspecting its directory entry names instead of relying
 * solely on the shared magic header (`FileHeader` -> HWP, `__substg1.0_`/`__properties_version1.0` -> MSG).
 */
export function sniffCfbfKind(bytes: Uint8Array): "hwp" | "msg" | "other" | null {
  if (bytes.byteLength < 512 || !isCfbfMagic(bytes)) return null;
  try {
    const { entries } = parseCfbf(bytes);
    if (entries.some((e) => e.name === "FileHeader")) return "hwp";
    if (
      entries.some((e) => e.name.startsWith("__substg1.0_") || e.name === "__properties_version1.0")
    ) {
      return "msg";
    }
    return "other";
  } catch {
    return null;
  }
}
