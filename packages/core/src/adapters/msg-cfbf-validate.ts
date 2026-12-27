import { VellumError } from "../errors.js";
import { isCfbfMagic } from "./cfbf-reader.js";
import { MAX_MSG_SECTORS } from "./email-limits.js";

export const FREESECT = 0xffffffff;
export const ENDOFCHAIN = 0xfffffffe;
export const FATSECT = 0xfffffffd;
export const DIFSECT = 0xfffffffc;
export const NOSTREAM = 0xffffffff;

export class ReadBudget {
  private used = 0;
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  consume(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes < 0 || this.used + bytes > this.limit) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        "Outlook MSG read limit exceeded while reading container data.",
        { details: { reason: "read_limit", limit: this.limit } },
      );
    }
    this.used += bytes;
  }
}

export function failCfbf(message: string): never {
  throw new VellumError("DOCUMENT_OPEN_FAILED", message, {
    details: { reason: "corrupt_structure" },
  });
}

export function sectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

export interface ValidatedCfbfHeader {
  sectorSize: number;
  miniSectorSize: number;
  miniStreamCutoff: number;
  maxFileSectors: number;
  numDirSectors: number;
  numFatSectors: number;
  firstDirSector: number;
  firstMiniFatSector: number;
  numMiniFatSectors: number;
  firstDifatSector: number;
  numDifatSectors: number;
}

function validateHeaderVersion(bytes: Uint8Array, view: DataView) {
  if (bytes.byteLength < 512 || !isCfbfMagic(bytes)) {
    failCfbf("Invalid OLE2 CFBF header signature.");
  }
  const byteOrder = view.getUint16(28, true);
  if (byteOrder !== 0xfffe) {
    failCfbf(`Invalid CFBF byte order marker: 0x${byteOrder.toString(16)}.`);
  }
  const majorVersion = view.getUint16(26, true);
  const sectorShift = view.getUint16(30, true);
  const validPair =
    (majorVersion === 3 && sectorShift === 9) || (majorVersion === 4 && sectorShift === 12);
  if (!validPair) {
    failCfbf(`Invalid CFBF version/sectorShift combination: v${majorVersion} / ${sectorShift}.`);
  }
  const sectorSize = 1 << sectorShift;
  if (bytes.byteLength < sectorSize * 2) {
    failCfbf("CFBF file is too small to contain header and required sectors.");
  }
  const miniSectorShift = view.getUint16(32, true);
  if (miniSectorShift !== 6) {
    failCfbf(`Unsupported CFBF mini-sector shift: ${miniSectorShift}.`);
  }
  const rawCutoff = view.getUint32(56, true);
  if (rawCutoff !== 0 && rawCutoff !== 4096) {
    failCfbf(`Invalid CFBF mini-stream cutoff size: ${rawCutoff}.`);
  }
  return {
    majorVersion,
    sectorSize,
    miniSectorSize: 1 << miniSectorShift,
    miniStreamCutoff: rawCutoff || 4096,
  };
}

function assertSectorBounds(hdr: ValidatedCfbfHeader, majorVersion: number): void {
  const { maxFileSectors, sectorSize, numDirSectors, numFatSectors } = hdr;
  const { numMiniFatSectors, numDifatSectors } = hdr;
  if (majorVersion === 3 && numDirSectors !== 0) {
    failCfbf(`CFBF v3 must declare 0 directory sectors, got ${numDirSectors}.`);
  }
  if (numFatSectors === 0 || numFatSectors > maxFileSectors || numFatSectors > MAX_MSG_SECTORS) {
    failCfbf(`CFBF FAT sector count ${numFatSectors} exceeds file bounds (${maxFileSectors}).`);
  }
  if (numDirSectors > maxFileSectors || numDirSectors > MAX_MSG_SECTORS) {
    failCfbf(
      `CFBF directory sector count ${numDirSectors} exceeds file bounds (${maxFileSectors}).`,
    );
  }
  const auxSum = numFatSectors + numDirSectors + numMiniFatSectors + numDifatSectors;
  if (
    numMiniFatSectors > maxFileSectors ||
    numDifatSectors > maxFileSectors ||
    auxSum > maxFileSectors
  ) {
    failCfbf("Combined CFBF declared sector counts exceed actual file size.");
  }
  const maxFatCapacity = 109 + numDifatSectors * (sectorSize / 4 - 1);
  if (numFatSectors > maxFatCapacity) {
    failCfbf(`CFBF FAT sector count ${numFatSectors} exceeds DIFAT capacity (${maxFatCapacity}).`);
  }
  if (hdr.firstDirSector >= maxFileSectors) {
    failCfbf(
      `CFBF first directory sector ${hdr.firstDirSector} is out of bounds (${maxFileSectors}).`,
    );
  }
  if (numMiniFatSectors > 0 && hdr.firstMiniFatSector >= maxFileSectors) {
    failCfbf("CFBF first MiniFAT sector is out of bounds.");
  }
  if (numDifatSectors > 0 && hdr.firstDifatSector >= maxFileSectors) {
    failCfbf("CFBF first DIFAT sector is out of bounds.");
  }
}

export function validateCfbfHeader(bytes: Uint8Array, view: DataView): ValidatedCfbfHeader {
  const base = validateHeaderVersion(bytes, view);
  const hdr: ValidatedCfbfHeader = {
    sectorSize: base.sectorSize,
    miniSectorSize: base.miniSectorSize,
    miniStreamCutoff: base.miniStreamCutoff,
    maxFileSectors: Math.floor((bytes.byteLength - base.sectorSize) / base.sectorSize),
    numDirSectors: view.getUint32(40, true),
    numFatSectors: view.getUint32(44, true),
    firstDirSector: view.getUint32(48, true),
    firstMiniFatSector: view.getUint32(60, true),
    numMiniFatSectors: view.getUint32(64, true),
    firstDifatSector: view.getUint32(68, true),
    numDifatSectors: view.getUint32(72, true),
  };
  assertSectorBounds(hdr, base.majorVersion);
  return hdr;
}

function collectCheckedDifat(
  bytes: Uint8Array,
  view: DataView,
  hdr: ValidatedCfbfHeader,
  budget: ReadBudget,
): number[] {
  const fatIds: number[] = [];
  const seenFat = new Set<number>();
  const pushFatId = (id: number) => {
    if (id === FREESECT) return;
    if (id >= hdr.maxFileSectors) failCfbf(`CFBF FAT sector reference ${id} is out of bounds.`);
    if (seenFat.has(id)) failCfbf(`CFBF FAT sector ${id} is referenced more than once.`);
    seenFat.add(id);
    fatIds.push(id);
  };

  for (let i = 0; i < 109 && fatIds.length < hdr.numFatSectors; i++) {
    pushFatId(view.getUint32(76 + i * 4, true));
  }

  const seenDifat = new Set<number>();
  let difatSector = hdr.firstDifatSector;
  let remaining = hdr.numDifatSectors;
  const perSector = hdr.sectorSize / 4;
  while (
    difatSector !== ENDOFCHAIN &&
    difatSector !== FREESECT &&
    remaining > 0 &&
    fatIds.length < hdr.numFatSectors
  ) {
    if (difatSector >= hdr.maxFileSectors)
      failCfbf(`CFBF DIFAT sector ${difatSector} is out of bounds.`);
    if (seenDifat.has(difatSector))
      failCfbf(`CFBF DIFAT chain cycle detected at sector ${difatSector}.`);
    seenDifat.add(difatSector);
    const off = sectorOffset(difatSector, hdr.sectorSize);
    if (off + hdr.sectorSize > bytes.byteLength) failCfbf("CFBF DIFAT sector exceeds file length.");
    budget.consume(hdr.sectorSize);
    for (let i = 0; i < perSector - 1 && fatIds.length < hdr.numFatSectors; i++) {
      pushFatId(view.getUint32(off + i * 4, true));
    }
    difatSector = view.getUint32(off + (perSector - 1) * 4, true);
    remaining -= 1;
  }

  if (fatIds.length !== hdr.numFatSectors) {
    failCfbf(`CFBF declared ${hdr.numFatSectors} FAT sectors but only found ${fatIds.length}.`);
  }
  return fatIds;
}

export function readCheckedFat(
  bytes: Uint8Array,
  view: DataView,
  hdr: ValidatedCfbfHeader,
  budget: ReadBudget,
): number[] {
  const fatSectorIds = collectCheckedDifat(bytes, view, hdr, budget);
  const perSector = hdr.sectorSize / 4;
  const fat: number[] = [];
  for (const sid of fatSectorIds) {
    const off = sectorOffset(sid, hdr.sectorSize);
    if (off + hdr.sectorSize > bytes.byteLength) failCfbf("CFBF FAT sector exceeds file length.");
    budget.consume(hdr.sectorSize);
    for (let i = 0; i < perSector; i++) fat.push(view.getUint32(off + i * 4, true));
  }
  return fat;
}
