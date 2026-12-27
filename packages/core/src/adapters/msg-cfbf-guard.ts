import type { CfbfDirEntry, CfbfDocument } from "./cfbf-reader.js";
import { MAX_MSG_CHAIN_STEPS, MAX_MSG_DIR_ENTRIES, MAX_MSG_READ_BYTES } from "./email-limits.js";
import {
  DIFSECT,
  ENDOFCHAIN,
  FATSECT,
  FREESECT,
  failCfbf,
  NOSTREAM,
  ReadBudget,
  readCheckedFat,
  sectorOffset,
  type ValidatedCfbfHeader,
  validateCfbfHeader,
} from "./msg-cfbf-validate.js";

const MAX_DIR_DEPTH = 64;
const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });

export interface MsgCfbfOptions {
  /** Cumulative byte budget across all CFBF table, directory, and stream reads (#1286). */
  maxReadBytes?: number;
}

function followCheckedChain(
  startSector: number,
  table: readonly number[],
  maxSectorId: number,
  label: string,
): number[] {
  if (startSector === ENDOFCHAIN || startSector === FREESECT) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  let cur = startSector;
  while (cur !== ENDOFCHAIN) {
    if (cur === FREESECT || cur === FATSECT || cur === DIFSECT) {
      failCfbf(`CFBF ${label} chain encountered reserved sector marker 0x${cur.toString(16)}.`);
    }
    if (cur >= table.length || cur >= maxSectorId) {
      failCfbf(`CFBF ${label} chain references out-of-bounds sector ${cur}.`);
    }
    if (seen.has(cur)) failCfbf(`CFBF ${label} chain cycle detected at sector ${cur}.`);
    if (out.length >= MAX_MSG_CHAIN_STEPS) {
      failCfbf(`CFBF ${label} chain exceeded maximum step limit.`);
    }
    seen.add(cur);
    out.push(cur);
    cur = table[cur] ?? ENDOFCHAIN;
  }
  return out;
}

function readCheckedChainBytes(
  bytes: Uint8Array,
  chain: readonly number[],
  hdr: ValidatedCfbfHeader,
  budget: ReadBudget,
  maxBytes?: number,
): Uint8Array {
  const target = maxBytes ?? chain.length * hdr.sectorSize;
  const total = Math.min(target, chain.length * hdr.sectorSize);
  budget.consume(total);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const sid of chain) {
    if (pos >= out.byteLength) break;
    const off = sectorOffset(sid, hdr.sectorSize);
    if (off + hdr.sectorSize > bytes.byteLength) {
      failCfbf(`CFBF sector ${sid} extends past end of file.`);
    }
    const len = Math.min(hdr.sectorSize, out.byteLength - pos);
    out.set(bytes.subarray(off, off + len), pos);
    pos += len;
  }
  return out.subarray(0, pos);
}

function parseCheckedDirectory(
  rawDir: Uint8Array,
  isV4: boolean,
  fileSize: number,
): CfbfDirEntry[] {
  const view = new DataView(rawDir.buffer, rawDir.byteOffset, rawDir.byteLength);
  const count = Math.floor(rawDir.byteLength / 128);
  if (count === 0 || count > MAX_MSG_DIR_ENTRIES) {
    failCfbf(`CFBF directory entry count ${count} is outside valid bounds.`);
  }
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
    if (nameLen > 64 || nameLen % 2 !== 0) {
      failCfbf(`CFBF directory entry ${i} has invalid name length ${nameLen}.`);
    }
    const cleanLen = nameLen >= 2 ? nameLen - 2 : 0;
    const name = utf16Decoder.decode(rawDir.subarray(base, base + cleanLen));
    const lowSize = view.getUint32(base + 120, true);
    const highSize = isV4 ? view.getUint32(base + 124, true) : 0;
    const size = highSize * 0x100000000 + lowSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > fileSize) {
      failCfbf(`CFBF directory entry ${i} declares size ${size} exceeding file size ${fileSize}.`);
    }
    entries.push({
      index: i,
      name,
      type,
      leftId: view.getUint32(base + 68, true),
      rightId: view.getUint32(base + 72, true),
      childId: view.getUint32(base + 76, true),
      startSector: view.getUint32(base + 116, true),
      size,
      path: "",
    });
  }
  return entries;
}

function enqueueDirChildren(
  entry: CfbfDirEntry,
  prefix: string,
  depth: number,
  pending: Array<{ id: number; prefix: string; depth: number }>,
): void {
  if (entry.leftId !== NOSTREAM) pending.push({ id: entry.leftId, prefix, depth: depth + 1 });
  if (entry.rightId !== NOSTREAM) pending.push({ id: entry.rightId, prefix, depth: depth + 1 });
  if (entry.childId !== NOSTREAM && entry.type === 1) {
    pending.push({ id: entry.childId, prefix: entry.path, depth: depth + 1 });
  }
}

function populateCheckedPaths(entries: CfbfDirEntry[]): void {
  const root = entries[0];
  if (root?.type !== 5) failCfbf("CFBF container is missing a valid Root Entry.");
  const visited = new Set<number>([0]);
  const pending: Array<{ id: number; prefix: string; depth: number }> = [];
  if (root.childId !== NOSTREAM) pending.push({ id: root.childId, prefix: "", depth: 0 });
  while (pending.length > 0) {
    const item = pending.pop();
    if (!item || item.id === NOSTREAM) continue;
    if (item.id >= entries.length) failCfbf(`CFBF directory link ${item.id} is out of bounds.`);
    if (visited.has(item.id)) failCfbf(`CFBF directory cycle detected at entry ${item.id}.`);
    if (item.depth > MAX_DIR_DEPTH) failCfbf("CFBF directory nesting depth exceeded.");
    visited.add(item.id);
    const entry = entries[item.id];
    if (!entry || entry.type === 0) continue;
    entry.path = item.prefix ? `${item.prefix}/${entry.name}` : entry.name;
    enqueueDirChildren(entry, item.prefix, item.depth, pending);
  }
}

function readMiniStreamEntry(
  entry: CfbfDirEntry,
  miniFat: readonly number[],
  miniStream: Uint8Array,
  miniSectorSize: number,
  budget: ReadBudget,
): Uint8Array {
  const maxMiniSectors = Math.floor(miniStream.byteLength / miniSectorSize);
  const chain = followCheckedChain(entry.startSector, miniFat, maxMiniSectors, "mini-stream");
  if (entry.size > chain.length * miniSectorSize) {
    failCfbf("CFBF mini-stream entry size exceeds its sector chain.");
  }
  budget.consume(entry.size);
  const out = new Uint8Array(entry.size);
  let pos = 0;
  for (const sid of chain) {
    if (pos >= out.byteLength) break;
    const off = sid * miniSectorSize;
    const len = Math.min(miniSectorSize, out.byteLength - pos);
    out.set(miniStream.subarray(off, off + len), pos);
    pos += len;
  }
  return out.subarray(0, pos);
}

/**
 * Validates OLE2/CFBF structure against actual file size and MS-CFB spec bounds BEFORE reading,
 * blocks sector/directory revisits (cycle guards), and enforces a cumulative read-byte cap (#1286).
 */
export function parseMsgCfbf(bytes: Uint8Array, options?: MsgCfbfOptions): CfbfDocument {
  const budget = new ReadBudget(options?.maxReadBytes ?? MAX_MSG_READ_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hdr = validateCfbfHeader(bytes, view);
  const fat = readCheckedFat(bytes, view, hdr, budget);

  const miniFatChain =
    hdr.numMiniFatSectors > 0
      ? followCheckedChain(hdr.firstMiniFatSector, fat, hdr.maxFileSectors, "MiniFAT")
      : [];
  if (hdr.numMiniFatSectors > 0 && miniFatChain.length !== hdr.numMiniFatSectors) {
    failCfbf("CFBF MiniFAT chain length does not match declared sector count.");
  }
  const rawMiniFat = readCheckedChainBytes(bytes, miniFatChain, hdr, budget);
  const miniFatView = new DataView(rawMiniFat.buffer, rawMiniFat.byteOffset, rawMiniFat.byteLength);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= rawMiniFat.byteLength; i += 4) {
    miniFat.push(miniFatView.getUint32(i, true));
  }

  const dirChain = followCheckedChain(hdr.firstDirSector, fat, hdr.maxFileSectors, "directory");
  if (dirChain.length === 0) failCfbf("CFBF container has an empty directory chain.");
  if (hdr.numDirSectors > 0 && dirChain.length !== hdr.numDirSectors) {
    failCfbf("CFBF directory chain length does not match declared sector count.");
  }
  const rawDir = readCheckedChainBytes(bytes, dirChain, hdr, budget);
  const entries = parseCheckedDirectory(rawDir, hdr.sectorSize === 4096, bytes.byteLength);
  populateCheckedPaths(entries);

  const root = entries[0];
  const miniStreamChain =
    root && root.size > 0
      ? followCheckedChain(root.startSector, fat, hdr.maxFileSectors, "mini-stream")
      : [];
  if (root && root.size > miniStreamChain.length * hdr.sectorSize) {
    failCfbf("CFBF root mini-stream size exceeds allocated sector chain.");
  }
  const miniStream =
    root && root.size > 0
      ? readCheckedChainBytes(bytes, miniStreamChain, hdr, budget, root.size)
      : new Uint8Array(0);

  return {
    entries: entries.filter((e) => e.type !== 0 && e.path !== ""),
    readStream(entry: CfbfDirEntry): Uint8Array {
      if (entry.type !== 2 || entry.size <= 0) return new Uint8Array(0);
      if (entry.size > bytes.byteLength) failCfbf("CFBF stream size exceeds file size.");
      if (entry.size < hdr.miniStreamCutoff && miniFat.length > 0 && miniStream.byteLength > 0) {
        return readMiniStreamEntry(entry, miniFat, miniStream, hdr.miniSectorSize, budget);
      }
      const chain = followCheckedChain(entry.startSector, fat, hdr.maxFileSectors, "stream");
      if (entry.size > chain.length * hdr.sectorSize) {
        failCfbf("CFBF stream entry size exceeds its sector chain.");
      }
      return readCheckedChainBytes(bytes, chain, hdr, budget, entry.size);
    },
  };
}
