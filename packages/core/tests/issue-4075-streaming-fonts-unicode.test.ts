import { describe, expect, it } from "vitest";
import { openCfbfStream } from "../src/adapters/cfbf-stream.js";
import { decodeDxfBytes } from "../src/adapters/dxf-bulge.js";
import { attachmentLazyReaders } from "../src/adapters/email-body-parts.js";
import { parseEmlStream } from "../src/adapters/eml-stream.js";
import { buildSlimHwpOle2 } from "../src/adapters/hwp-ole2-slim.js";
import { parseMsgStream } from "../src/adapters/msg-stream.js";
import type { RandomAccessSource } from "../src/random-access-source.js";
import { isEncryptedHwpBytes } from "../src/worker/hwp-encrypt-check.js";
import { HwpRuntime } from "../src/worker/hwp-runtime.js";
import { readPdfFace } from "../src/worker/pdfium-font-data.js";
import { createPageTextCache } from "../src/worker/pdfium-redaction-text-cache.js";
import { readTextPageBulkString } from "../src/worker/pdfium-search.js";

function memSource(bytes: Uint8Array): RandomAccessSource {
  return {
    size: bytes.byteLength,
    async readSlice(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
}

function writeUtf16Name(buf: Uint8Array, base: number, name: string): void {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < name.length; i++) dv.setUint16(base + i * 2, name.charCodeAt(i), true);
  dv.setUint16(base + 64, (name.length + 1) * 2, true);
}

function solveCfbfTableCounts(baseCount: number): { fatCount: number; difatCount: number } {
  let fatCount = Math.max(1, Math.ceil((baseCount + 1) / 128));
  let difatCount = 0;
  for (let p = 0; p < 8; p++) {
    const nextDifat = fatCount > 109 ? Math.ceil((fatCount - 109) / 127) : 0;
    const nextFat = Math.max(1, Math.ceil((baseCount + fatCount + nextDifat) / 128));
    if (nextFat === fatCount && nextDifat === difatCount) break;
    fatCount = nextFat;
    difatCount = nextDifat;
  }
  return { fatCount, difatCount };
}

function writeCfbfTables(
  sectors: Uint8Array[],
  fat: number[],
): { fatIds: number[]; difatIds: number[] } {
  const SECTOR = 512;
  const FREE = 0xffffffff;
  const EOC = 0xfffffffe;
  const { fatCount, difatCount } = solveCfbfTableCounts(fat.length);
  const fatIds = Array.from({ length: fatCount }, () => {
    const id = sectors.length;
    sectors.push(new Uint8Array(SECTOR));
    fat.push(0xfffffffd);
    return id;
  });
  const difatIds = Array.from({ length: difatCount }, () => {
    const id = sectors.length;
    sectors.push(new Uint8Array(SECTOR));
    fat.push(0xfffffffc);
    return id;
  });
  for (let d = 0; d < difatCount; d++) {
    const sec = sectors[difatIds[d] ?? -1];
    if (!sec) continue;
    const sdv = new DataView(sec.buffer);
    for (let j = 0; j < 127; j++) sdv.setUint32(j * 4, fatIds[109 + d * 127 + j] ?? FREE, true);
    sdv.setUint32(127 * 4, difatIds[d + 1] ?? EOC, true);
  }
  for (let f = 0; f < fatCount; f++) {
    const sec = sectors[fatIds[f] ?? -1];
    if (!sec) continue;
    const sdv = new DataView(sec.buffer);
    for (let j = 0; j < 128; j++) sdv.setUint32(j * 4, fat[f * 128 + j] ?? FREE, true);
  }
  return { fatIds, difatIds };
}

function buildMinimalCfbf(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const SECTOR = 512;
  const FREE = 0xffffffff;
  const EOC = 0xfffffffe;
  const NOSTREAM = 0xffffffff;
  const sectors: Uint8Array[] = [];
  const fat: number[] = [];

  const alloc = (data: Uint8Array): number => {
    if (data.length === 0) return EOC;
    const count = Math.ceil(data.length / SECTOR);
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      const s = new Uint8Array(SECTOR);
      s.set(data.subarray(i * SECTOR, (i + 1) * SECTOR));
      sectors.push(s);
      fat.push(i + 1 < count ? first + i + 1 : EOC);
    }
    return first;
  };

  const starts = entries.map((e) => alloc(e.data));
  const dirCount = Math.ceil((1 + entries.length) / 4) * 4;
  const dir = new Uint8Array(dirCount * 128);
  const dv = new DataView(dir.buffer);
  writeUtf16Name(dir, 0, "Root Entry");
  dir[66] = 5;
  dir[67] = 1;
  dv.setUint32(68, NOSTREAM, true);
  dv.setUint32(72, NOSTREAM, true);
  dv.setUint32(76, entries.length > 0 ? 1 : NOSTREAM, true);
  dv.setUint32(116, EOC, true);
  entries.forEach((e, idx) => {
    const base = (idx + 1) * 128;
    writeUtf16Name(dir, base, e.name);
    dir[base + 66] = 2;
    dir[base + 67] = 1;
    dv.setUint32(base + 68, NOSTREAM, true);
    dv.setUint32(base + 72, idx + 1 < entries.length ? idx + 2 : NOSTREAM, true);
    dv.setUint32(base + 76, NOSTREAM, true);
    dv.setUint32(base + 116, starts[idx] ?? EOC, true);
    dv.setUint32(base + 120, e.data.byteLength, true);
  });
  const dirStart = alloc(dir);
  const { fatIds, difatIds } = writeCfbfTables(sectors, fat);

  const hdr = new Uint8Array(SECTOR);
  hdr.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  const hv = new DataView(hdr.buffer);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 3, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, fatIds.length, true);
  hv.setUint32(48, dirStart, true);
  hv.setUint32(56, 0, true);
  hv.setUint32(60, EOC, true);
  hv.setUint32(68, difatIds[0] ?? EOC, true);
  hv.setUint32(72, difatIds.length, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + i * 4, fatIds[i] ?? FREE, true);
  const out = new Uint8Array(SECTOR + sectors.length * SECTOR);
  out.set(hdr, 0);
  for (let i = 0; i < sectors.length; i++) {
    const sec = sectors[i];
    if (sec) out.set(sec, (i + 1) * SECTOR);
  }
  return out;
}

function buildStoredZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const cds: Uint8Array[] = [];
  let off = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lfh.set(nameBytes, 30);
    parts.push(lfh, f.data);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, off, true);
    cd.set(nameBytes, 46);
    cds.push(cd);
    off += lfh.length + f.data.length;
  }
  const cdStart = off;
  const cdSize = cds.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  const all = [...parts, ...cds, eocd];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let pos = 0;
  for (const b of all) {
    out.set(b, pos);
    pos += b.length;
  }
  return out;
}

describe("issue #4075: streaming HWP/email, multi-charset fonts, HWP encrypt, DXF, non-BMP", () => {
  it("packs and re-reads CFBF v3 > 109 FAT sectors via DIFAT chain", async () => {
    const bigPayload = new Uint8Array(7 * 1024 * 1024 + 512);
    bigPayload[0] = 0x42;
    bigPayload[bigPayload.length - 1] = 0x99;
    const raw = buildMinimalCfbf([{ name: "FileHeader", data: bigPayload }]);
    const slim = await buildSlimHwpOle2(memSource(raw));
    const hv = new DataView(slim.bytes.buffer, slim.bytes.byteOffset, 512);
    expect(hv.getUint32(44, true)).toBeGreaterThan(109);
    expect(hv.getUint32(72, true)).toBeGreaterThan(0);
    const reopened = await openCfbfStream(memSource(slim.bytes));
    const entry = reopened.entries.find((e) => e.name === "FileHeader");
    expect(entry?.size).toBe(bigPayload.length);
    const roundtrip = await reopened.readStream(entry as NonNullable<typeof entry>);
    expect(roundtrip[0]).toBe(0x42);
    expect(roundtrip[roundtrip.length - 1]).toBe(0x99);
  });

  it("streams EML preserving raw binary, charset decoding, line-start boundary, and nested multipart", async () => {
    const enc = new TextEncoder();
    const parts = [
      enc.encode('Content-Type: multipart/mixed; boundary="OUTER"\r\nSubject: Test\r\n\r\n'),
      enc.encode('--OUTER\r\nContent-Type: multipart/alternative; boundary="INNER"\r\n\r\n'),
      enc.encode(
        "--INNER\r\nContent-Type: text/plain; charset=euc-kr\r\nContent-Transfer-Encoding: 8bit\r\n\r\n",
      ),
      // "한글" in EUC-KR + inline "--INNER" that must NOT split the part
      new Uint8Array([
        0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0x2d, 0x2d, 0x49, 0x4e, 0x4e, 0x45, 0x52, 0x0d, 0x0a,
      ]),
      enc.encode("--INNER--\r\n"),
      enc.encode(
        '--OUTER\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="raw.bin"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n',
      ),
      new Uint8Array([0xff, 0xfe, 0x80, 0x90]),
      enc.encode("\r\n--OUTER--\r\n"),
    ];
    const total = parts.reduce((s, p) => s + p.length, 0);
    const eml = new Uint8Array(total);
    let pos = 0;
    for (const p of parts) {
      eml.set(p, pos);
      pos += p.length;
    }
    const parsed = await parseEmlStream(memSource(eml), "test.eml");
    expect(parsed.bodyText).toContain("한글");
    expect(parsed.bodyText).toContain("--INNER");
    expect(parsed.attachments).toHaveLength(1);
    const att = parsed.attachments[0];
    expect(att).toBeDefined();
    const attBytes = att ? await attachmentLazyReaders.get(att)?.() : undefined;
    expect(Array.from(attBytes?.slice(0, 4) ?? [])).toEqual([0xff, 0xfe, 0x80, 0x90]);
  });

  it("reads codepage and FILETIME date from MSG __properties_version1.0 in streaming mode", async () => {
    const props = new Uint8Array(32 + 32);
    const pv = new DataView(props.buffer);
    // PR_INTERNET_CPID = 0x3FDE0003 -> 949 (euc-kr)
    pv.setUint32(32, 0x3fde0003, true);
    pv.setUint32(40, 949, true);
    // PR_CLIENT_SUBMIT_TIME = 0x00390040 -> 2025-01-01T00:00:00Z
    const filetime = BigInt(Date.UTC(2025, 0, 1) + 11_644_473_600_000) * 10_000n;
    pv.setUint32(48, 0x00390040, true);
    pv.setUint32(56, Number(filetime & 0xffffffffn), true);
    pv.setUint32(60, Number(filetime >> 32n), true);
    // Subject "한글" in EUC-KR
    const subj = new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]);
    const msg = buildMinimalCfbf([
      { name: "__properties_version1.0", data: props },
      { name: "__substg1.0_0037001E", data: subj },
    ]);
    const parsed = await parseMsgStream(memSource(msg), "test.msg");
    expect(parsed.subject).toBe("한글");
    expect(parsed.date).toContain("2025");
  });

  it("detects multiple OS/2 ulCodePageRange1 charsets in SFNT fonts", () => {
    const head = new Uint8Array(54);
    const cmap = new Uint8Array(4);
    const maxp = new Uint8Array(6);
    const os2 = new Uint8Array(86);
    const ov = new DataView(os2.buffer);
    ov.setUint16(0, 1, false); // version 1
    ov.setUint32(78, (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20), false);
    const tables = [
      { tag: 0x4f532f32, data: os2 },
      { tag: 0x636d6170, data: cmap },
      { tag: 0x68656164, data: head },
      { tag: 0x6d617870, data: maxp },
    ];
    const headerSize = 12 + tables.length * 16;
    const total = headerSize + tables.reduce((s, t) => s + t.data.length, 0);
    const fontBytes = new Uint8Array(total);
    const fv = new DataView(fontBytes.buffer);
    fv.setUint32(0, 0x00010000, false);
    fv.setUint16(4, tables.length, false);
    let off = headerSize;
    tables.forEach((t, i) => {
      fv.setUint32(12 + i * 16, t.tag, false);
      fv.setUint32(12 + i * 16 + 8, off, false);
      fv.setUint32(12 + i * 16 + 12, t.data.length, false);
      fontBytes.set(t.data, off);
      off += t.data.length;
    });
    const face = readPdfFace({
      id: "cjk",
      family: "NotoCJK",
      fileName: "cjk.ttf",
      bytes: fontBytes,
    });
    expect(face?.charsets).toEqual(expect.arrayContaining([128, 129, 134, 136]));
  });

  it("detects HWP5 and HWPX encryption flags structurally and rejects before calling rhwp", async () => {
    const enc = new TextEncoder();
    const hdr = new Uint8Array(40);
    hdr.set(enc.encode("HWP Document File"), 0);
    new DataView(hdr.buffer).setUint32(36, 0x02, true);
    const encHwp5 = buildMinimalCfbf([{ name: "FileHeader", data: hdr }]);
    const plainHdr = new Uint8Array(hdr);
    new DataView(plainHdr.buffer).setUint32(36, 0x00, true);
    const plainHwp5 = buildMinimalCfbf([{ name: "FileHeader", data: plainHdr }]);
    expect(isEncryptedHwpBytes(encHwp5)).toBe(true);
    expect(isEncryptedHwpBytes(plainHwp5)).toBe(false);

    const encHwpx = buildStoredZip([
      {
        name: "META-INF/manifest.xml",
        data: enc.encode(
          "<odf:manifest><odf:file-entry><odf:encryption-data/></odf:file-entry></odf:manifest>",
        ),
      },
    ]);
    const plainHwpx = buildStoredZip([
      { name: "META-INF/manifest.xml", data: enc.encode("<odf:manifest/>") },
    ]);
    expect(isEncryptedHwpBytes(encHwpx)).toBe(true);
    expect(isEncryptedHwpBytes(plainHwpx)).toBe(false);

    let constructed = false;
    const runtime = new HwpRuntime(async () => ({
      default: async () => {},
      // biome-ignore lint/style/useNamingConvention: External @rhwp/core API symbol
      HwpDocument: class {
        constructor() {
          constructed = true;
          throw new Error("should not run");
        }
      } as never,
    }));
    await runtime.init("/wasm");
    expect(() => runtime.open(encHwp5, "secret.hwp")).toThrow(/password/i);
    expect(constructed).toBe(false);
  });

  it("scans DXF HEADER up to 128 KiB and maps expanded codepages", () => {
    const padding = "999\ncomment padding line\n".repeat(450); // > 10 KiB
    const dxf = `0\nSECTION\n2\nHEADER\n${padding}9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nANSI_1253\n0\nENDSEC\n`;
    const enc = new TextEncoder().encode(dxf);
    const decoded = decodeDxfBytes(enc);
    expect(decoded.warnings).toEqual([]);
  });

  it("preserves non-BMP Unicode code points in PageTextCache and bulk text fallback", () => {
    const codes = [0x41, 0x1f600, 0x42]; // A😀B
    const mockPdfium = {
      // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
      _FPDFText_CountChars: () => codes.length,
      _FPDFText_GetUnicode: (_tp: number, idx: number) => codes[idx] ?? 0,
      _FPDFText_GetCharBox: () => 0,
      // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
    };
    const bulk = readTextPageBulkString(mockPdfium as never, 1);
    expect(bulk).toBe("A😀B");
    const cache = createPageTextCache(mockPdfium as never, 1, 0);
    expect(cache.ensureLoaded().pageText).toBe("A😀B");
    expect(cache.findObjTextStart("B", { left: 0, right: 10, bottom: 0, top: 10 })).toBe(-1);
  });
});
