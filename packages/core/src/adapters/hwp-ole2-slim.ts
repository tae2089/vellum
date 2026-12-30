import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { openCfbfStream } from "./cfbf-stream.js";

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const NOSTREAM = 0xffffffff;
const SECTOR_SIZE = 512;
const INTS_PER_SECTOR = SECTOR_SIZE / 4;
const DIFAT_ENTRIES_PER_SECTOR = INTS_PER_SECTOR - 1;
const HEADER_DIFAT_COUNT = 109;
const MINI_SECTOR_CUTOFF = 4096;
const MAX_STRUCT_BYTES = 64 * 1024 * 1024;
const MAX_BINDATA_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_BINDATA_ENTRY_BYTES = 32 * 1024 * 1024;

const CFBF_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const STUB_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

interface CfbfNode {
  name: string;
  type: 1 | 2 | 5;
  data: Uint8Array;
  children: CfbfNode[];
  index: number;
  startSector: number;
}

function writeUtf16Name(buf: Uint8Array, base: number, name: string): void {
  const truncated = name.slice(0, 31);
  for (let i = 0; i < truncated.length; i++) {
    const code = truncated.charCodeAt(i);
    buf[base + i * 2] = code & 0xff;
    buf[base + i * 2 + 1] = (code >>> 8) & 0xff;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint16(base + 64, (truncated.length + 1) * 2, true);
}

function buildDirectoryBuffer(nodes: readonly CfbfNode[]): Uint8Array {
  const dirEntries = Math.ceil(nodes.length / 4) * 4;
  const dirBuf = new Uint8Array(dirEntries * 128);
  const dv = new DataView(dirBuf.buffer);
  for (const node of nodes) {
    const base = node.index * 128;
    writeUtf16Name(dirBuf, base, node.name);
    dirBuf[base + 66] = node.type;
    dirBuf[base + 67] = 1; // black
    dv.setUint32(base + 68, NOSTREAM, true);
    dv.setUint32(base + 72, NOSTREAM, true);
    dv.setUint32(base + 76, node.children[0]?.index ?? NOSTREAM, true);
    if (node.type === 2 || node.type === 5) {
      dv.setUint32(base + 116, node.type === 5 ? ENDOFCHAIN : node.startSector, true);
      dv.setUint32(base + 120, node.type === 5 ? 0 : node.data.byteLength, true);
    }
  }
  for (const node of nodes) {
    for (let i = 0; i + 1 < node.children.length; i++) {
      const cur = node.children[i];
      const nxt = node.children[i + 1];
      if (cur && nxt) dv.setUint32(cur.index * 128 + 72, nxt.index, true);
    }
  }
  return dirBuf;
}

function computeFatAndDifatCounts(baseCount: number): { fatCount: number; difatCount: number } {
  let fatCount = Math.max(1, Math.ceil((baseCount + 1) / INTS_PER_SECTOR));
  let difatCount = 0;
  for (let pass = 0; pass < 8; pass++) {
    const nextDifat =
      fatCount > HEADER_DIFAT_COUNT
        ? Math.ceil((fatCount - HEADER_DIFAT_COUNT) / DIFAT_ENTRIES_PER_SECTOR)
        : 0;
    const nextFat = Math.max(1, Math.ceil((baseCount + fatCount + nextDifat) / INTS_PER_SECTOR));
    if (nextFat === fatCount && nextDifat === difatCount) break;
    fatCount = nextFat;
    difatCount = nextDifat;
  }
  return { fatCount, difatCount };
}

function writeDifatSectorContents(
  sectors: Uint8Array[],
  difatSectorIds: readonly number[],
  fatSectorIds: readonly number[],
): void {
  for (let d = 0; d < difatSectorIds.length; d++) {
    const sec = sectors[difatSectorIds[d] ?? -1];
    if (!sec) continue;
    const dv = new DataView(sec.buffer);
    const startIdx = HEADER_DIFAT_COUNT + d * DIFAT_ENTRIES_PER_SECTOR;
    for (let j = 0; j < DIFAT_ENTRIES_PER_SECTOR; j++) {
      dv.setUint32(j * 4, fatSectorIds[startIdx + j] ?? FREESECT, true);
    }
    dv.setUint32(DIFAT_ENTRIES_PER_SECTOR * 4, difatSectorIds[d + 1] ?? ENDOFCHAIN, true);
  }
}

function appendFatAndDifatSectors(
  fat: number[],
  sectors: Uint8Array[],
): { fatSectorIds: number[]; firstDifatSector: number; difatSectorCount: number } {
  const { fatCount, difatCount } = computeFatAndDifatCounts(fat.length);
  const allocMarked = (count: number, marker: number): number[] => {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(sectors.length);
      sectors.push(new Uint8Array(SECTOR_SIZE));
      fat.push(marker);
    }
    return ids;
  };
  const fatSectorIds = allocMarked(fatCount, FATSECT);
  const difatSectorIds = allocMarked(difatCount, DIFSECT);
  writeDifatSectorContents(sectors, difatSectorIds, fatSectorIds);
  for (let s = 0; s < fatCount; s++) {
    const sec = sectors[fatSectorIds[s] ?? -1];
    if (!sec) continue;
    const sv = new DataView(sec.buffer);
    for (let j = 0; j < INTS_PER_SECTOR; j++) {
      sv.setUint32(j * 4, fat[s * INTS_PER_SECTOR + j] ?? FREESECT, true);
    }
  }
  return {
    fatSectorIds,
    firstDifatSector: difatSectorIds[0] ?? ENDOFCHAIN,
    difatSectorCount: difatCount,
  };
}

/** Builds a valid 512-byte-sector OLE2 CFBF v3 archive. */
function packCfbfV3(root: CfbfNode): Uint8Array {
  const nodes: CfbfNode[] = [];
  const register = (node: CfbfNode) => {
    node.index = nodes.length;
    nodes.push(node);
    for (const child of node.children) register(child);
  };
  register(root);

  const fat: number[] = [];
  const sectors: Uint8Array[] = [];
  const allocChain = (data: Uint8Array): number => {
    if (data.byteLength === 0) return ENDOFCHAIN;
    const count = Math.ceil(data.byteLength / SECTOR_SIZE);
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      const sec = new Uint8Array(SECTOR_SIZE);
      sec.set(data.subarray(i * SECTOR_SIZE, (i + 1) * SECTOR_SIZE));
      sectors.push(sec);
      fat.push(i + 1 < count ? first + i + 1 : ENDOFCHAIN);
    }
    return first;
  };
  for (const node of nodes) {
    node.startSector = node.type === 2 ? allocChain(node.data) : ENDOFCHAIN;
  }
  const firstDirSector = allocChain(buildDirectoryBuffer(nodes));
  const { fatSectorIds, firstDifatSector, difatSectorCount } = appendFatAndDifatSectors(
    fat,
    sectors,
  );

  const header = new Uint8Array(SECTOR_SIZE);
  header.set(CFBF_SIG, 0);
  const hv = new DataView(header.buffer);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 3, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, fatSectorIds.length, true);
  hv.setUint32(48, firstDirSector, true);
  hv.setUint32(56, MINI_SECTOR_CUTOFF, true);
  hv.setUint32(60, ENDOFCHAIN, true);
  hv.setUint32(68, firstDifatSector, true);
  hv.setUint32(72, difatSectorCount, true);
  for (let i = 0; i < HEADER_DIFAT_COUNT; i++) {
    hv.setUint32(76 + i * 4, fatSectorIds[i] ?? FREESECT, true);
  }

  const out = new Uint8Array(SECTOR_SIZE + sectors.length * SECTOR_SIZE);
  out.set(header, 0);
  for (let i = 0; i < sectors.length; i++) {
    const sec = sectors[i];
    if (sec) out.set(sec, (i + 1) * SECTOR_SIZE);
  }
  return out;
}

function insertPath(root: CfbfNode, path: string, data: Uint8Array): void {
  const parts = path.split("/").filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i] ?? "";
    const isLeaf = i === parts.length - 1;
    let next = cur.children.find((c) => c.name === name && c.type === (isLeaf ? 2 : 1));
    if (!next) {
      next = {
        name,
        type: isLeaf ? 2 : 1,
        data: isLeaf ? data : new Uint8Array(0),
        children: [],
        index: 0,
        startSector: ENDOFCHAIN,
      };
      cur.children.push(next);
    }
    cur = next;
  }
}

/**
 * Repacks a streaming OLE2 HWP 5.0 file into a compact CFBF buffer, preserving structural/text
 * streams and `BinData/*` up to `64 MiB` total while substituting oversized `BinData/*` streams
 * with a valid 1×1 PNG stub and warning (#3973, #3989).
 */
export async function buildSlimHwpOle2(
  source: RandomAccessSource,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const doc = await openCfbfStream(source);
  const root: CfbfNode = {
    name: "Root Entry",
    type: 5,
    data: new Uint8Array(0),
    children: [],
    index: 0,
    startSector: ENDOFCHAIN,
  };
  const warnings: string[] = [];
  let structTotal = 0;
  let binDataTotal = 0;

  for (const entry of doc.entries) {
    if (entry.type !== 2 || !entry.path) continue;
    const lower = entry.path.toLowerCase();
    if (lower === "prvimage") continue;
    if (lower.startsWith("bindata/")) {
      const fits =
        entry.size <= MAX_BINDATA_ENTRY_BYTES &&
        binDataTotal + entry.size <= MAX_BINDATA_TOTAL_BYTES;
      if (!fits) {
        warnings.push(`Skipped oversized HWP OLE2 BinData stream: ${entry.path}`);
        insertPath(root, entry.path, STUB_PNG_1X1);
        continue;
      }
      binDataTotal += entry.size;
      insertPath(root, entry.path, await doc.readStream(entry, MAX_BINDATA_ENTRY_BYTES));
      continue;
    }
    if (structTotal + entry.size > MAX_STRUCT_BYTES) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `HWP OLE2 structural stream "${entry.path}" exceeds the in-memory parsing budget.`,
        { details: { sizeBytes: structTotal + entry.size, maxDocumentBytes: MAX_STRUCT_BYTES } },
      );
    }
    structTotal += entry.size;
    insertPath(root, entry.path, await doc.readStream(entry, MAX_STRUCT_BYTES));
  }

  return { bytes: packCfbfV3(root), warnings };
}
