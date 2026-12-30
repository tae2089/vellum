// biome-ignore-all lint/style/useNamingConvention: mock Rust C ABI exports
import { createDecipheriv } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as corePublic from "../src/index.js";
import {
  aesCbcEncryptPkcs7,
  buildAes256SecurityEntries,
  bytesToHex,
  computeFileEncryptionKey,
  computeOwnerEntry,
  deriveAes128ObjectKey,
  deriveObjectKey,
  encryptPdfBytes,
  rc4Transform,
} from "../src/index.js";
import {
  parseStreamLengthSpec,
  verifyEncryptedStreamLengths,
} from "../src/pdf-encryption-length.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  type BinaryWasmExports,
  encryptAesCbcWithWasm,
  encryptRc4WithWasm,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decryptAesCbcNode(key: Uint8Array, ivAndCt: Uint8Array): Uint8Array {
  const algo = key.length === 32 ? "aes-256-cbc" : "aes-128-cbc";
  const decipher = createDecipheriv(algo, key, ivAndCt.subarray(0, 16));
  const pt = Buffer.concat([decipher.update(ivAndCt.subarray(16)), decipher.final()]);
  return new Uint8Array(pt);
}

function buildPdfWithStream(
  payload: string,
  options: {
    lengthMode: "direct" | "indirect-after" | "indirect-before" | "indirect-gen2" | "indirect-ws";
    extraDict?: string;
    customLengthBody?: string;
    lengthGenMismatch?: boolean;
    omitLength?: boolean;
    duplicateLength?: boolean;
    sharedIndirect?: boolean;
  },
): Uint8Array {
  const extra = options.extraDict ? ` ${options.extraDict}` : "";
  const lenObjNum = options.lengthMode === "indirect-before" ? 4 : 6;
  const streamObjNum = options.lengthMode === "indirect-before" ? 5 : 4;
  const infoObjNum = options.lengthMode === "indirect-before" ? 6 : 5;
  const lenGen = options.lengthMode === "indirect-gen2" ? 2 : 0;
  const declaredLenGen = options.lengthGenMismatch ? lenGen + 1 : lenGen;

  let lengthEntry = `/Length ${payload.length}`;
  if (options.omitLength) {
    lengthEntry = "";
  } else if (options.duplicateLength) {
    lengthEntry = `/Length ${payload.length} /Length ${payload.length}`;
  } else if (options.lengthMode === "indirect-ws") {
    lengthEntry = `/Length\t ${lenObjNum}\n  % gen comment\n  ${declaredLenGen}\r\n R`;
  } else if (options.lengthMode !== "direct") {
    lengthEntry = `/Length ${lenObjNum} ${declaredLenGen} R`;
  }

  const lines = [
    "%PDF-1.7",
    "1 0 obj",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "endobj",
    "2 0 obj",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "endobj",
    "3 0 obj",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${streamObjNum} 0 R >>`,
    "endobj",
  ];

  const lenBody = options.customLengthBody ?? `${payload.length}`;
  const pushLenObj = () => {
    lines.push(`${lenObjNum} ${lenGen} obj`, lenBody, "endobj");
  };
  const pushStreamObj = (objNum: number) => {
    lines.push(
      `${objNum} 0 obj`,
      `<<${extra} ${lengthEntry} >>`,
      "stream",
      payload,
      "endstream",
      "endobj",
    );
  };

  if (options.lengthMode === "indirect-before") {
    pushLenObj();
    pushStreamObj(streamObjNum);
    lines.push(`${infoObjNum} 0 obj`, "<< /Title (Phase 94-2 Test) >>", "endobj");
  } else {
    pushStreamObj(streamObjNum);
    lines.push(`${infoObjNum} 0 obj`, "<< /Title (Phase 94-2 Test) >>", "endobj");
    if (options.lengthMode !== "direct") {
      pushLenObj();
    }
    if (options.sharedIndirect) {
      pushStreamObj(7);
    }
  }

  const size = options.sharedIndirect ? 8 : 7;
  lines.push("trailer", `<< /Size ${size} /Root 1 0 R /Info ${infoObjNum} 0 R >>`, "%%EOF", "");
  return encodeRawLatin1(lines.join("\n"));
}

function readEncryptedStreamAndKey(
  encryptedPdf: Uint8Array,
  password: string,
  ownerPassword: string,
  streamObjNum: number,
  algorithm: "rc4-128" | "aes-128" | "aes-256",
  docId?: Uint8Array,
): { decrypted: Uint8Array; recordedLength: number; actualLength: number } {
  const objects = parseIndirectObjects(encryptedPdf);
  const byId = new Map(objects.map((o) => [o.objectNumber, o]));
  const streamObj = byId.get(streamObjNum);
  expect(streamObj).toBeDefined();
  const text = decodeRawLatin1(encryptedPdf);

  const encryptRef = /\/Encrypt\s+(\d+)\s+0\s+R/.exec(text);
  expect(encryptRef?.[1]).toBeDefined();
  const encryptObj = byId.get(Number(encryptRef?.[1]));
  expect(encryptObj).toBeDefined();
  const encDict = decodeRawLatin1(encryptObj?.bodyBytes ?? new Uint8Array());
  const pMatch = /\/P\s+(-?\d+)/.exec(encDict);
  const permFlags = Number(pMatch?.[1]);

  let key: Uint8Array;
  if (algorithm === "aes-256") {
    const uMatch = /\/U\s*<([0-9A-Fa-f]+)>/.exec(encDict);
    const ueMatch = /\/UE\s*<([0-9A-Fa-f]+)>/.exec(encDict);
    expect(uMatch?.[1] && ueMatch?.[1]).toBeTruthy();
    const uBytes = hexToBytes(uMatch?.[1] ?? "");
    const ueBytes = hexToBytes(ueMatch?.[1] ?? "");
    const uKeySalt = uBytes.subarray(40, 48);
    const kHash = corePublic.computeHash2B(new TextEncoder().encode(password), uKeySalt);
    const decipher = createDecipheriv("aes-256-cbc", kHash, new Uint8Array(16));
    decipher.setAutoPadding(false);
    key = new Uint8Array(Buffer.concat([decipher.update(ueBytes), decipher.final()]));
  } else {
    const owner = computeOwnerEntry(password, ownerPassword);
    const fileKey = computeFileEncryptionKey(password, owner, permFlags, docId ?? new Uint8Array());
    key =
      algorithm === "aes-128"
        ? deriveAes128ObjectKey(fileKey, streamObjNum, 0)
        : deriveObjectKey(fileKey, streamObjNum, 0);
  }

  const streamBody = streamObj?.bodyBytes ?? new Uint8Array();
  const initialSplit = splitObjectStream(streamBody);
  expect(initialSplit).not.toBeNull();
  const dictText = decodeRawLatin1(streamBody.subarray(0, initialSplit?.dictEnd));
  const lengthSpec = parseStreamLengthSpec(dictText);
  let recordedLength: number;
  if (lengthSpec.kind === "indirect") {
    const lenObj = byId.get(lengthSpec.objectNumber);
    expect(lenObj).toBeDefined();
    recordedLength = Number(decodeRawLatin1(lenObj?.bodyBytes ?? new Uint8Array()).trim());
  } else {
    recordedLength = lengthSpec.value;
  }

  const split = splitObjectStream(streamBody, recordedLength);
  expect(split).not.toBeNull();
  const encryptedBytes = streamBody.subarray(split?.dataStart, split?.dataEnd);
  const decrypted =
    algorithm === "rc4-128"
      ? rc4Transform(key, encryptedBytes)
      : decryptAesCbcNode(key, encryptedBytes);
  return { decrypted, recordedLength, actualLength: encryptedBytes.length };
}

function createZeroizeMockHeap(bytes = 1024 * 1024) {
  const heap = new Uint8Array(bytes);
  let cursor = 16;
  const allocs: Array<{ ptr: number; size: number }> = [];
  const freed: number[] = [];
  const freedOut: Array<{ ptr: number; len: number; snapshot: Uint8Array }> = [];
  let failAtAlloc = Number.POSITIVE_INFINITY;
  let allocCount = 0;

  return {
    HEAPU8: heap,
    allocs,
    freed,
    freedOut,
    setFailAtAlloc(n: number) {
      failAtAlloc = n;
    },
    _malloc(size: number) {
      allocCount++;
      if (allocCount === failAtAlloc) return 0;
      const ptr = Math.ceil(cursor / 8) * 8;
      cursor = ptr + Math.max(1, size);
      allocs.push({ ptr, size });
      return ptr;
    },
    _free(ptr: number) {
      freed.push(ptr);
    },
    UTF8ToString: () => "",
    _vellum_rs_free_string: () => {},
    _vellum_rs_free_bytes(ptr: number, len: number) {
      freedOut.push({ ptr, len, snapshot: heap.slice(ptr, ptr + len) });
    },
    writeOut(outLenPtr: number, outBytes: Uint8Array) {
      const ptr = this._malloc(outBytes.byteLength);
      heap.set(outBytes, ptr);
      new DataView(heap.buffer).setUint32(outLenPtr, outBytes.byteLength, true);
      return ptr;
    },
  };
}

afterEach(() => {
  setBinaryWasmModule(null);
});

describe("Phase 94-2: PDF crypto zeroization & API isolation (#1202)", () => {
  it("removes deterministic entropy/IV args and types from public @vellum-sdk/core API", () => {
    expect("Aes256DeterministicEntropy" in corePublic).toBe(false);
    expect("aesCbcEncryptPkcs7WithIvForTest" in corePublic).toBe(false);
    expect("buildAes256SecurityEntriesWithEntropyForTest" in corePublic).toBe(false);
    expect(aesCbcEncryptPkcs7.length).toBe(2);
    expect(buildAes256SecurityEntries.length).toBe(3);

    const key = new Uint8Array(16).fill(0x33);
    const pt = new TextEncoder().encode("synthetic-message");
    const c1 = aesCbcEncryptPkcs7(key, pt);
    const c2 = aesCbcEncryptPkcs7(key, pt);
    expect(bytesToHex(c1.subarray(0, 16))).not.toBe(bytesToHex(c2.subarray(0, 16)));
    expect(decryptAesCbcNode(key, c1)).toEqual(pt);
    expect(decryptAesCbcNode(key, c2)).toEqual(pt);

    const e1 = buildAes256SecurityEntries("open", "owner", -1028);
    const e2 = buildAes256SecurityEntries("open", "owner", -1028);
    expect(bytesToHex(e1.fileKey)).not.toBe(bytesToHex(e2.fileKey));
    expect(bytesToHex(e1.userEntry)).not.toBe(bytesToHex(e2.userEntry));
  });

  it("zeroizes WASM key/iv/data/out buffers before free and on partial OOM failure", () => {
    const heap = createZeroizeMockHeap();
    const mod = {
      ...heap,
      _vellum_rs_encrypt_aes_cbc: vi.fn(
        (_k: number, _kl: number, _iv: number, _d: number, _dl: number, outLenPtr: number) =>
          heap.writeOut(outLenPtr, new Uint8Array(32).fill(0x7a)),
      ),
      _vellum_rs_encrypt_rc4: vi.fn(
        (_k: number, _kl: number, _d: number, _dl: number, outLenPtr: number) =>
          heap.writeOut(outLenPtr, new Uint8Array([1, 2, 3, 4])),
      ),
    } as unknown as BinaryWasmExports;

    const aesOut = encryptAesCbcWithWasm(
      new Uint8Array(32).fill(0xaa),
      new Uint8Array(16).fill(0xbb),
      new Uint8Array(48).fill(0xcc),
      mod,
    );
    expect(aesOut?.byteLength).toBe(32);
    expect(heap.freedOut[0]?.snapshot.every((b) => b === 0)).toBe(true);
    for (const a of heap.allocs) {
      expect(heap.HEAPU8.subarray(a.ptr, a.ptr + a.size).every((b) => b === 0)).toBe(true);
    }

    const rc4Out = encryptRc4WithWasm(
      new Uint8Array(16).fill(0x11),
      new Uint8Array(24).fill(0x22),
      mod,
    );
    expect(Array.from(rc4Out ?? [])).toEqual([1, 2, 3, 4]);
    expect(heap.freedOut[1]?.snapshot.every((b) => b === 0)).toBe(true);

    const oomHeap = createZeroizeMockHeap();
    oomHeap.setFailAtAlloc(3); // fail on data allocation after key & IV were already written
    const oomMod = {
      ...oomHeap,
      _vellum_rs_encrypt_aes_cbc: vi.fn(),
    } as unknown as BinaryWasmExports;
    expect(() =>
      encryptAesCbcWithWasm(
        new Uint8Array(16).fill(0xee),
        new Uint8Array(16).fill(0xdd),
        new Uint8Array(32).fill(0xff),
        oomMod,
      ),
    ).toThrow();
    expect(oomHeap.freed.length).toBe(2);
    for (const a of oomHeap.allocs) {
      expect(oomHeap.HEAPU8.subarray(a.ptr, a.ptr + a.size).every((b) => b === 0)).toBe(true);
    }
  });
});

describe("Phase 94-2: direct & indirect stream /Length update & verification (#1327)", () => {
  const payload = "BT /F1 12 Tf 72 720 Td (Roundtrip endstream OK!) Tj ET";
  const docId = new Uint8Array(16).fill(0x42);

  it.each(["rc4-128", "aes-128", "aes-256"] as const)(
    "roundtrips direct and indirect /Length streams byte-for-byte (%s)",
    (algorithm) => {
      for (const lengthMode of [
        "direct",
        "indirect-after",
        "indirect-before",
        "indirect-gen2",
        "indirect-ws",
      ] as const) {
        const pdf = buildPdfWithStream(payload, {
          lengthMode,
          extraDict: "/Params << /Length 999 >> /Label (/Length 123)",
        });
        const encrypted = encryptPdfBytes(pdf, {
          userPassword: "pw-roundtrip",
          ownerPassword: "owner-roundtrip",
          algorithm,
          documentId: docId,
        });
        const streamObjNum = lengthMode === "indirect-before" ? 5 : 4;
        const { decrypted, recordedLength, actualLength } = readEncryptedStreamAndKey(
          encrypted.bytes,
          "pw-roundtrip",
          "owner-roundtrip",
          streamObjNum,
          algorithm,
          docId,
        );
        expect(recordedLength).toBe(actualLength);
        expect(decodeRawLatin1(decrypted)).toBe(payload);

        const text = decodeRawLatin1(encrypted.bytes);
        expect(text).toContain("/Params << /Length 999 >>");
        if (lengthMode === "indirect-ws") {
          expect(text).toMatch(/\/Length\s+\d+\s+% gen comment\s+\d+\s+R/);
        } else if (lengthMode !== "direct") {
          expect(text).toMatch(/\/Length\s+\d+\s+\d+\s+R/);
        }
      }
    },
    20_000,
  );

  it.each([
    [
      "missing indirect length object",
      { lengthMode: "indirect-after" as const, customLengthBody: undefined, missing: true },
    ],
    ["stale generation", { lengthMode: "indirect-gen2" as const, lengthGenMismatch: true }],
    [
      "non-integer string length object",
      { lengthMode: "indirect-after" as const, customLengthBody: "(54)" },
    ],
    ["negative length object", { lengthMode: "indirect-after" as const, customLengthBody: "-10" }],
    ["chained indirect ref", { lengthMode: "indirect-after" as const, customLengthBody: "9 0 R" }],
    [
      "extra token in length object",
      { lengthMode: "indirect-after" as const, customLengthBody: "54 55" },
    ],
    [
      "shared ambiguous indirect length",
      { lengthMode: "indirect-after" as const, sharedIndirect: true },
    ],
    ["missing /Length field", { lengthMode: "direct" as const, omitLength: true }],
    ["duplicate /Length field", { lengthMode: "direct" as const, duplicateLength: true }],
    [
      "mismatched indirect plaintext length",
      { lengthMode: "indirect-after" as const, customLengthBody: "5" },
    ],
  ])("fails closed with VellumError on %s", (_label, cfg) => {
    let pdf = buildPdfWithStream(payload, cfg);
    if ("missing" in cfg && cfg.missing) {
      pdf = encodeRawLatin1(decodeRawLatin1(pdf).replace(/6 0 obj\n[^\n]+\nendobj\n/, ""));
    }
    expect(() => encryptPdfBytes(pdf, { userPassword: "pw", algorithm: "aes-256" })).toThrow(
      expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" }),
    );
  });

  it("verifyEncryptedStreamLengths rejects tampered recorded length", () => {
    const streamObj = {
      objectNumber: 4,
      generationNumber: 0,
      bodyBytes: encodeRawLatin1("<< /Length 6 0 R >>\nstream\n0123456789abcdef\nendstream"),
    };
    const badLenObj = {
      objectNumber: 6,
      generationNumber: 0,
      bodyBytes: encodeRawLatin1("\n15\n"),
    };
    expect(() =>
      verifyEncryptedStreamLengths(
        [streamObj, badLenObj],
        [{ objectNumber: 4, expectedLength: 16 }],
      ),
    ).toThrow(expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" }));
  });
});
