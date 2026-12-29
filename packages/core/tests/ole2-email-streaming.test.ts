import { describe, expect, it } from "vitest";
import { parseCfbf } from "../src/adapters/cfbf-reader.js";
import { EmailDocumentAdapter, type EmailDocumentInfo } from "../src/adapters/email-adapter.js";
import { HwpWasmDocumentAdapter, type HwpWorkerClientLike } from "../src/adapters/hwp-adapter.js";
import { VellumError } from "../src/errors.js";
import type { RandomAccessSource } from "../src/random-access-source.js";

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const NOSTREAM = 0xffffffff;
const SECTOR = 512;
const CFBF_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const encoder = new TextEncoder();

interface SparseCfbfStream {
  path: string;
  data: Uint8Array;
  virtualSize?: number;
}

/**
 * Builds a virtual OLE2 CFBF v3 `RandomAccessSource` whose large streams occupy 1+ GiB of
 * virtual sector addresses without allocating RAM for their unread payload sectors.
 */
interface TestCfbfNode {
  name: string;
  type: 1 | 2 | 5;
  data: Uint8Array;
  virtualSize: number;
  children: TestCfbfNode[];
  index: number;
  startSector: number;
}

function insertTestStream(root: TestCfbfNode, s: SparseCfbfStream): void {
  const parts = s.path.split("/").filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i] ?? "";
    const isLeaf = i === parts.length - 1;
    let next = cur.children.find((c) => c.name === name && c.type === (isLeaf ? 2 : 1));
    if (!next) {
      next = {
        name,
        type: isLeaf ? 2 : 1,
        data: isLeaf ? s.data : new Uint8Array(0),
        virtualSize: isLeaf ? (s.virtualSize ?? s.data.byteLength) : 0,
        children: [],
        index: 0,
        startSector: ENDOFCHAIN,
      };
      cur.children.push(next);
    }
    cur = next;
  }
}

function buildTestTree(streams: readonly SparseCfbfStream[]): TestCfbfNode[] {
  const root: TestCfbfNode = {
    name: "Root Entry",
    type: 5,
    data: new Uint8Array(0),
    virtualSize: 0,
    children: [],
    index: 0,
    startSector: ENDOFCHAIN,
  };
  for (const s of streams) insertTestStream(root, s);
  const nodes: TestCfbfNode[] = [];
  const register = (n: TestCfbfNode) => {
    n.index = nodes.length;
    nodes.push(n);
    for (const c of n.children) register(c);
  };
  register(root);
  return nodes;
}

function writeTestDirBuf(nodes: readonly TestCfbfNode[]): Uint8Array {
  const dirBuf = new Uint8Array(Math.ceil(nodes.length / 4) * 4 * 128);
  const dv = new DataView(dirBuf.buffer);
  for (const n of nodes) {
    const base = n.index * 128;
    for (let i = 0; i < n.name.length && i < 31; i++) {
      const code = n.name.charCodeAt(i);
      dirBuf[base + i * 2] = code & 0xff;
      dirBuf[base + i * 2 + 1] = (code >>> 8) & 0xff;
    }
    dv.setUint16(base + 64, (Math.min(31, n.name.length) + 1) * 2, true);
    dirBuf[base + 66] = n.type;
    dirBuf[base + 67] = 1;
    dv.setUint32(base + 68, NOSTREAM, true);
    dv.setUint32(base + 72, NOSTREAM, true);
    dv.setUint32(base + 76, n.children[0]?.index ?? NOSTREAM, true);
    dv.setUint32(base + 116, n.type === 2 ? n.startSector : ENDOFCHAIN, true);
    dv.setUint32(base + 120, n.type === 2 ? n.virtualSize : 0, true);
  }
  for (const n of nodes) {
    for (let i = 0; i + 1 < n.children.length; i++) {
      const cur = n.children[i];
      const nxt = n.children[i + 1];
      if (cur && nxt) dv.setUint32(cur.index * 128 + 72, nxt.index, true);
    }
  }
  return dirBuf;
}

function makeCfbfHeader(dirStart: number, fatSector: number): Uint8Array {
  const header = new Uint8Array(SECTOR);
  header.set(CFBF_SIG, 0);
  const hv = new DataView(header.buffer);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 3, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, 1, true);
  hv.setUint32(48, dirStart, true);
  hv.setUint32(56, 0, true);
  hv.setUint32(60, ENDOFCHAIN, true);
  hv.setUint32(68, ENDOFCHAIN, true);
  for (let i = 0; i < 109; i++) hv.setUint32(76 + i * 4, i === 0 ? fatSector : FREESECT, true);
  return header;
}

function buildVirtualCfbfSource(streams: readonly SparseCfbfStream[]) {
  const nodes = buildTestTree(streams);
  const segments: Array<{ offset: number; bytes: Uint8Array }> = [];
  const realFat = new Map<number, number>();
  let nextSector = 0;
  for (const n of nodes) {
    if (n.type !== 2) continue;
    if (n.virtualSize > SECTOR * 16) {
      n.startSector = nextSector;
      realFat.set(nextSector++, ENDOFCHAIN);
      continue;
    }
    const count = Math.ceil(n.data.byteLength / SECTOR);
    n.startSector = count > 0 ? nextSector : ENDOFCHAIN;
    for (let i = 0; i < count; i++) {
      const sec = new Uint8Array(SECTOR);
      sec.set(n.data.subarray(i * SECTOR, (i + 1) * SECTOR));
      segments.push({ offset: (nextSector + 1) * SECTOR, bytes: sec });
      realFat.set(nextSector, i + 1 < count ? nextSector + 1 : ENDOFCHAIN);
      nextSector++;
    }
  }
  const dirBuf = writeTestDirBuf(nodes);
  const dirStart = nextSector;
  const dirSectors = Math.ceil(dirBuf.byteLength / SECTOR);
  const fatSector = dirStart + dirSectors;
  realFat.set(fatSector, FATSECT);
  for (let i = 0; i < dirSectors; i++) {
    realFat.set(dirStart + i, i + 1 < dirSectors ? dirStart + i + 1 : ENDOFCHAIN);
  }
  segments.push({ offset: (dirStart + 1) * SECTOR, bytes: dirBuf });
  const fatBuf = new Uint8Array(SECTOR);
  const fv = new DataView(fatBuf.buffer);
  for (let i = 0; i < SECTOR / 4; i++) fv.setUint32(i * 4, realFat.get(i) ?? FREESECT, true);
  segments.push({ offset: (fatSector + 1) * SECTOR, bytes: fatBuf });
  segments.push({ offset: 0, bytes: makeCfbfHeader(dirStart, fatSector) });

  const totalSize = 1_100 * 1024 * 1024;
  let readAllCalls = 0;
  const readBytes = (off: number, len: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, Math.min(len, totalSize - off)));
    const end = off + out.byteLength;
    for (const seg of segments) {
      const lo = Math.max(off, seg.offset);
      const hi = Math.min(end, seg.offset + seg.bytes.byteLength);
      if (lo < hi) out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - off);
    }
    return out;
  };
  const headerBytes = readBytes(0, 65_536);
  const source: RandomAccessSource = {
    kind: "blob",
    size: totalSize,
    headerBytes,
    async readSlice(off, len) {
      return readBytes(off, len);
    },
    async readAll() {
      readAllCalls++;
      throw new Error("readAll must not be called for streaming OLE2/email");
    },
  };
  return { source, headerBytes, readAllCalls: () => readAllCalls };
}

function encodeUtf16Le(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = (c >>> 8) & 0xff;
  }
  return out;
}

const ONE_POINT_ZERO_FIVE_GIB = 1_050 * 1024 * 1024;

describe("OLE2 / MSG / EML / HWP 5.0 streaming (#3989)", () => {
  it("streams a 1.1 GiB Outlook MSG without reading attachment binary bytes", async () => {
    const msg = buildVirtualCfbfSource([
      { path: "__substg1.0_0037001F", data: encodeUtf16Le("Big MSG Subject") },
      { path: "__substg1.0_1000001F", data: encodeUtf16Le("Hello lazy MSG body") },
      {
        path: "__attach_version1.0_#00000000/__substg1.0_3707001F",
        data: encodeUtf16Le("huge.zip"),
      },
      {
        path: "__attach_version1.0_#00000000/__substg1.0_37010102",
        data: new Uint8Array(0),
        virtualSize: ONE_POINT_ZERO_FIVE_GIB,
      },
      {
        path: "__attach_version1.0_#00000001/__substg1.0_3707001F",
        data: encodeUtf16Le("note.txt"),
      },
      { path: "__attach_version1.0_#00000001/__substg1.0_37010102", data: encoder.encode("hi!") },
    ]);

    const adapter = new EmailDocumentAdapter();
    const info = (await adapter.load(
      {
        bytes: msg.headerBytes,
        totalSize: msg.source.size,
        randomAccess: msg.source,
        fileName: "big.msg",
        mimeType: "application/vnd.ms-outlook",
      },
      {},
    )) as EmailDocumentInfo;
    expect(info.title).toBe("Big MSG Subject");
    expect((await adapter.getPageText(0)).fullText).toContain("Hello lazy MSG body");
    expect(info.mailAttachments?.count).toBe(2);
    expect(msg.readAllCalls()).toBe(0);

    const huge = info.mailAttachments?.files.find((f) => f.fileName === "huge.zip");
    await expect(huge?.read?.()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError && err.code === "STREAMING_MEMORY_LIMIT_EXCEEDED",
    );
    const note = info.mailAttachments?.files.find((f) => f.fileName === "note.txt");
    const bytes = await note?.read?.();
    expect(new TextDecoder().decode(bytes)).toBe("hi!");
    adapter.dispose();
  });

  it("streams a 1.1 GiB multipart EML with lazy base64 attachment reading", async () => {
    const boundary = "vellum-boundary";
    const head = encoder.encode(
      [
        "Subject: Big EML",
        "From: alice@example.com",
        "To: bob@example.com",
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Hello lazy EML body",
        `--${boundary}`,
        'Content-Type: text/plain; name="note.txt"',
        'Content-Disposition: attachment; filename="note.txt"',
        "Content-Transfer-Encoding: base64",
        "",
        btoa("lazy-decoded!"),
        `--${boundary}`,
        'Content-Type: application/octet-stream; name="giant.bin"',
        'Content-Disposition: attachment; filename="giant.bin"',
        "Content-Transfer-Encoding: base64",
        "",
        "",
      ].join("\r\n"),
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const giantOffset = head.byteLength;
    const totalSize = giantOffset + ONE_POINT_ZERO_FIVE_GIB + tail.byteLength;
    let readAllCalls = 0;
    const readBytes = (off: number, len: number): Uint8Array => {
      const out = new Uint8Array(Math.max(0, Math.min(len, totalSize - off)));
      const end = off + out.byteLength;
      const copySeg = (segOff: number, seg: Uint8Array) => {
        const lo = Math.max(off, segOff);
        const hi = Math.min(end, segOff + seg.byteLength);
        if (lo < hi) out.set(seg.subarray(lo - segOff, hi - segOff), lo - off);
      };
      copySeg(0, head);
      copySeg(giantOffset + ONE_POINT_ZERO_FIVE_GIB, tail);
      return out;
    };
    const headerBytes = readBytes(0, 65_536);
    const source: RandomAccessSource = {
      kind: "blob",
      size: totalSize,
      headerBytes,
      async readSlice(off, len) {
        return readBytes(off, len);
      },
      async readAll() {
        readAllCalls++;
        throw new Error("readAll must not be called for streaming EML");
      },
    };
    const adapter = new EmailDocumentAdapter();
    const info = (await adapter.load(
      {
        bytes: headerBytes,
        totalSize,
        randomAccess: source,
        fileName: "big.eml",
        mimeType: "message/rfc822",
      },
      {},
    )) as EmailDocumentInfo;
    expect(info.title).toBe("Big EML");
    expect((await adapter.getPageText(0)).fullText).toContain("Hello lazy EML body");
    expect(readAllCalls).toBe(0);
    const note = info.mailAttachments?.files.find((f) => f.fileName === "note.txt");
    expect(new TextDecoder().decode(await note?.read?.())).toBe("lazy-decoded!");
    const giant = info.mailAttachments?.files.find((f) => f.fileName === "giant.bin");
    await expect(giant?.read?.()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError && err.code === "STREAMING_MEMORY_LIMIT_EXCEEDED",
    );
    adapter.dispose();
  });

  it("repacks a 1.1 GiB OLE2 HWP 5.0 into a slim valid CFBF with warning", async () => {
    const hwpOle2 = buildVirtualCfbfSource([
      { path: "FileHeader", data: encoder.encode("HWP Document File") },
      { path: "DocInfo", data: new Uint8Array([1, 2, 3, 4]) },
      { path: "BodyText/Section0", data: new Uint8Array([5, 6, 7, 8]) },
      {
        path: "BinData/BIN0001.bmp",
        data: new Uint8Array(0),
        virtualSize: ONE_POINT_ZERO_FIVE_GIB,
      },
    ]);
    const received: Uint8Array[] = [];
    const mockWorker: HwpWorkerClientLike = {
      async init() {
        return "mock";
      },
      async open(bytes) {
        received.push(bytes);
        return {
          title: "big.hwp",
          mimeType: "application/x-hwp",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
          outline: [],
        };
      },
      async renderPageSvg() {
        return "<svg/>";
      },
      async getPageText() {
        return { pageIndex: 0, pageWidth: 595, pageHeight: 842, fullText: "ok", spans: [] };
      },
      async search() {
        return { query: "", totalMatches: 0, matches: [] };
      },
      dispose() {},
    };
    const adapter = new HwpWasmDocumentAdapter(mockWorker);
    const info = await adapter.load(
      {
        bytes: hwpOle2.headerBytes,
        totalSize: hwpOle2.source.size,
        randomAccess: hwpOle2.source,
        fileName: "big.hwp",
        mimeType: "application/x-hwp",
      },
      { assetsPath: "/vellum-assets" },
    );
    expect(info.pageCount).toBe(1);
    expect(info.warnings?.some((w) => w.includes("BinData/BIN0001.bmp"))).toBe(true);
    expect(hwpOle2.readAllCalls()).toBe(0);
    const slimBytes = received[0];
    if (!slimBytes) throw new Error("Expected slim CFBF bytes");
    expect(slimBytes.byteLength).toBeLessThan(64 * 1024);
    const reparsed = parseCfbf(slimBytes);
    expect(reparsed.entries.some((e) => e.path === "BodyText/Section0")).toBe(true);
    adapter.dispose();
  });
});
