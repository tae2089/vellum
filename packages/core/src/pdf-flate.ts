const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + (data[i] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class LsbBitWriter {
  private readonly out: number[] = [];
  private buf = 0;
  private count = 0;
  write(val: number, bits: number): void {
    this.buf |= val << this.count;
    this.count += bits;
    while (this.count >= 8) {
      this.out.push(this.buf & 0xff);
      this.buf >>>= 8;
      this.count -= 8;
    }
  }
  writeRev(val: number, bits: number): void {
    let rev = 0;
    for (let i = 0; i < bits; i++) rev = (rev << 1) | ((val >> i) & 1);
    this.write(rev, bits);
  }
  finish(): Uint8Array {
    if (this.count > 0) this.out.push(this.buf & 0xff);
    return new Uint8Array(this.out);
  }
}

function writeLiteral(bw: LsbBitWriter, sym: number): void {
  if (sym <= 143) bw.writeRev(0x30 + sym, 8);
  else if (sym <= 255) bw.writeRev(0x190 + (sym - 144), 9);
  else if (sym <= 279) bw.writeRev(sym - 256, 7);
  else bw.writeRev(0xc0 + (sym - 280), 8);
}

function writeMatch(bw: LsbBitWriter, length: number, dist: number): void {
  let lenIdx = LENGTH_BASE.length - 1;
  while (lenIdx > 0 && (LENGTH_BASE[lenIdx] ?? 0) > length) lenIdx -= 1;
  writeLiteral(bw, 257 + lenIdx);
  const le = LENGTH_EXTRA[lenIdx] ?? 0;
  if (le > 0) bw.write(length - (LENGTH_BASE[lenIdx] ?? 0), le);

  let distIdx = DIST_BASE.length - 1;
  while (distIdx > 0 && (DIST_BASE[distIdx] ?? 0) > dist) distIdx -= 1;
  bw.writeRev(distIdx, 5);
  const de = DIST_EXTRA[distIdx] ?? 0;
  if (de > 0) bw.write(dist - (DIST_BASE[distIdx] ?? 0), de);
}

function findBestMatch(
  data: Uint8Array,
  pos: number,
  head: Int32Array,
  hash: number,
): { len: number; dist: number } {
  const prev = head[hash] ?? -1;
  head[hash] = pos;
  if (prev < 0 || pos - prev > 32768) return { len: 0, dist: 0 };
  const maxLen = Math.min(258, data.length - pos);
  let len = 0;
  while (len < maxLen && data[prev + len] === data[pos + len]) len += 1;
  return len >= 3 ? { len, dist: pos - prev } : { len: 0, dist: 0 };
}

/**
 * Pure-TS synchronous zlib/Deflate encoder (RFC 1950/1951, LZ77 + fixed Huffman).
 * Works identically in Node, browsers, and Dedicated Web Workers with zero dependencies.
 */
export function zlibDeflateSync(data: Uint8Array): Uint8Array {
  const bw = new LsbBitWriter();
  bw.write(1, 1); // BFINAL=1
  bw.write(1, 2); // BTYPE=01 (fixed Huffman)

  const head = new Int32Array(16384).fill(-1);
  let pos = 0;
  while (pos < data.length) {
    if (pos + 2 < data.length) {
      const h =
        (((data[pos] ?? 0) << 6) ^ ((data[pos + 1] ?? 0) << 3) ^ (data[pos + 2] ?? 0)) & 0x3fff;
      const m = findBestMatch(data, pos, head, h);
      if (m.len >= 3) {
        writeMatch(bw, m.len, m.dist);
        pos += m.len;
        continue;
      }
    }
    writeLiteral(bw, data[pos++] ?? 0);
  }
  writeLiteral(bw, 256); // EOB

  const deflated = bw.finish();
  const out = new Uint8Array(2 + deflated.length + 4);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(deflated, 2);
  const checksum = adler32(data);
  const v = new DataView(out.buffer);
  v.setUint32(2 + deflated.length, checksum, false);
  return out;
}

export async function zlibInflateAsync(
  data: Uint8Array,
  maxBytes?: number,
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(c) {
        c.enqueue(copy);
        c.close();
      },
    }).pipeThrough(new DecompressionStream("deflate"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}
