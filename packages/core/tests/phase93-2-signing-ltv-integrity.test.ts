import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { attachmentFields } from "../src/pdf-attachment-values.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { bytesToHex, concatBytes } from "../src/pdf-crypto.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { sha256Bytes } from "../src/pdf-sha.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import {
  assertDocumentStatePreserved,
  capturePdfDocumentState,
} from "../src/pdf-signing-integrity.js";
import {
  appendPadesLtvDssIncrement,
  appendPadesLtvDssIncrementWithTimestamp,
  enrichSignatureReportWithLtv,
} from "../src/signature-ltv.js";
import { SignerWorkflowController } from "../src/signer-workflow.js";
import type { PdfSignatureReport } from "../src/types.js";

const VALID_DER = new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]);

function derLen(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  return new Uint8Array([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derTlv(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes([new Uint8Array([tag]), derLen(content.byteLength), content]);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Builds a minimal RFC 3161 DER TimeStampToken wrapping `TSTInfo.messageImprint`. */
function makeRfc3161TokenDer(sha256Hex: string, algOidHex = "608648016503040201"): Uint8Array {
  const algId = derTlv(
    0x30,
    concatBytes([derTlv(0x06, hexToBytes(algOidHex)), new Uint8Array([0x05, 0x00])]),
  );
  const imprint = derTlv(0x30, concatBytes([algId, derTlv(0x04, hexToBytes(sha256Hex))]));
  const tstInfo = derTlv(
    0x30,
    concatBytes([
      derTlv(0x02, new Uint8Array([0x01])), // version
      derTlv(0x06, new Uint8Array([0x2a, 0x03, 0x04])), // policy
      imprint,
    ]),
  );
  const encap = derTlv(
    0x30,
    concatBytes([
      derTlv(0x06, hexToBytes("2a864886f70d0109100104")), // id-ct-TSTInfo
      derTlv(0xa0, derTlv(0x04, tstInfo)),
    ]),
  );
  const signedData = derTlv(
    0x30,
    concatBytes([derTlv(0x02, new Uint8Array([0x03])), derTlv(0x31, new Uint8Array(0)), encap]),
  );
  return derTlv(
    0x30,
    concatBytes([
      derTlv(0x06, hexToBytes("2a864886f70d010702")), // id-signedData
      derTlv(0xa0, signedData),
    ]),
  );
}

function buildClassicPdf(
  objects: ReadonlyArray<{ id: number; body: string; gen?: number }>,
  opts: { root?: string; extraTrailer?: string } = {},
): Uint8Array {
  let pdf = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  for (const { id, body, gen = 0 } of objects) {
    offsets.set(id, pdf.length);
    generations.set(id, gen);
    pdf += `${id} ${gen} obj\n${body}\nendobj\n`;
  }
  const size = Math.max(...objects.map((o) => o.id)) + 1;
  const xrefOffset = pdf.length;
  pdf += formatClassicXref(offsets, generations);
  pdf += `trailer\n<< /Size ${size} /Root ${opts.root ?? "1 0 R"}${opts.extraTrailer ?? ""} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function appendClassicRevision(
  base: Uint8Array,
  updates: ReadonlyArray<{ id: number; body: string; gen?: number }>,
  opts: {
    root?: string;
    prevXref: number;
    size: number;
    extraTrailer?: string;
    freeIds?: number[];
  },
): Uint8Array {
  let text = decodeRawLatin1(base);
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  for (const { id, body, gen = 0 } of updates) {
    offsets.set(id, text.length);
    generations.set(id, gen);
    text += `${id} ${gen} obj\n${body}\nendobj\n`;
  }
  const xrefOffset = text.length;
  let xref = formatClassicXref(offsets, generations);
  if (opts.freeIds && opts.freeIds.length > 0) {
    const freeLines = opts.freeIds.map((id) => `${id} 1\n0000000000 00001 f \n`).join("");
    xref += freeLines;
  }
  text += `${xref}trailer\n<< /Size ${opts.size} /Root ${opts.root ?? "1 0 R"} /Prev ${opts.prevXref}${opts.extraTrailer ?? ""} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

function makeSimplePdf(extraCatalog = ""): Uint8Array {
  const stream = "BT /F1 12 Tf 72 720 Td (Original Page 1) Tj ET";
  return buildClassicPdf([
    { id: 1, body: `<< /Type /Catalog /Pages 2 0 R${extraCatalog} >>` },
    { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>" },
    { id: 4, body: `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream` },
  ]);
}

function readLatestDss(pdfBytes: Uint8Array) {
  const objects = parseIndirectObjects(pdfBytes);
  const byNum = new Map(objects.map((o) => [o.objectNumber, o]));
  const catalog = byNum.get(1);
  if (!catalog) throw new Error("Missing catalog 1 0 R");
  const dssRef = attachmentFields(decodeRawLatin1(catalog.bodyBytes).trim()).get("DSS");
  if (!dssRef) throw new Error("Missing /DSS in catalog");
  const dssId = Number.parseInt(dssRef, 10);
  const dssObj = byNum.get(dssId);
  if (!dssObj) throw new Error(`Missing /DSS object ${dssId}`);
  const fields = attachmentFields(decodeRawLatin1(dssObj.bodyBytes).trim());
  const readBlobs = (key: string) => {
    const raw = fields.get(key) ?? "";
    const nums = [...raw.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));
    return nums.map((n) => {
      const obj = byNum.get(n);
      if (!obj) throw new Error(`Missing DSS stream object ${n}`);
      const sp = splitObjectStream(obj.bodyBytes);
      if (!sp) throw new Error(`DSS object ${n} is not a stream`);
      return obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd);
    });
  };
  return {
    fields,
    certs: readBlobs("Certs"),
    ocsps: readBlobs("OCSPs"),
    crls: readBlobs("CRLs"),
  };
}

function makeBaseReport(
  overrides: Partial<PdfSignatureReport["signatures"][0]> = {},
): PdfSignatureReport {
  return {
    hasSignatures: true,
    allValidStructure: true,
    allCryptographicallyVerified: true,
    signatures: [
      {
        index: 0,
        byteRange: [0, 8, 8, 8],
        validByteRange: true,
        coversWholeDocument: true,
        hasPkcs7Payload: true,
        contentsByteLength: 64,
        digestSha256: "a".repeat(64),
        status: "valid",
        cryptographicallyVerified: true,
        ltvEnabled: false,
        ...overrides,
      },
    ],
  };
}

describe("Phase 93-2 — #1328 external signer validation, timeout, abort, retry", () => {
  it("signPdfBytes rejects empty and malformed DER signatures and allows retry", async () => {
    const pdf = makeSimplePdf();
    const badResponses: unknown[] = [
      new Uint8Array(0),
      new TextEncoder().encode("not-der"),
      new Uint8Array([0x30, 0x05, 0x01, 0x02]),
      new Uint8Array([0x30, 0x01, 0x02, 0x99]),
      new Uint8Array([0x30, 0xff, 0x01, 0x02]),
      new Uint8Array([0x30, 0x82, 0x01]),
    ];
    for (const bad of badResponses) {
      await expect(
        signPdfBytes(pdf, {
          fieldName: "ApprovalSig",
          externalSigner: () => bad as Uint8Array,
        }),
      ).rejects.toThrow(VellumError);
    }

    const ok = await signPdfBytes(pdf, {
      fieldName: "ApprovalSig",
      externalSigner: () => VALID_DER,
    });
    expect(ok.fieldName).toBe("ApprovalSig");
    expect(ok.signatureBytesLength).toBe(VALID_DER.length);
  });

  it("signPdfBytes enforces timeout and AbortSignal cancellation and allows retry", async () => {
    const pdf = makeSimplePdf();
    const beforeCopy = pdf.slice();

    await expect(
      signPdfBytes(pdf, {
        fieldName: "Sig1",
        signerTimeoutMs: 25,
        externalSigner: () => new Promise<Uint8Array>(() => {}),
      }),
    ).rejects.toThrow(/timed out/i);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      signPdfBytes(pdf, {
        fieldName: "Sig1",
        signal: preAborted.signal,
        externalSigner: vi.fn(() => VALID_DER),
      }),
    ).rejects.toThrow(/aborted/i);

    const midAbort = new AbortController();
    let seenAborted = false;
    const pending = signPdfBytes(pdf, {
      fieldName: "Sig1",
      signal: midAbort.signal,
      externalSigner: async (_digest, _bytes, ctx) =>
        new Promise<Uint8Array>((_resolve, reject) => {
          ctx?.signal?.addEventListener("abort", () => {
            seenAborted = true;
            reject(new Error("cancelled"));
          });
        }),
    });
    setTimeout(() => midAbort.abort(), 15);
    await expect(pending).rejects.toThrow(/aborted/i);
    expect(seenAborted).toBe(true);
    expect(pdf).toEqual(beforeCopy);

    const retried = await signPdfBytes(pdf, {
      fieldName: "Sig1",
      externalSigner: () => VALID_DER,
    });
    expect(retried.fieldName).toBe("Sig1");
  });

  it("SignerWorkflowController rejects malformed/empty responses, timeout, and cancel without leaving signedAt, and allows retry", async () => {
    const ctrl = new SignerWorkflowController([{ id: "s1", name: "Alice", order: 1 }]);
    ctrl.assignField({
      id: "f1",
      signerId: "s1",
      type: "signature",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.08 },
      required: true,
    });
    const doc = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

    for (const badHex of ["", "   ", "zzzz", "30abc", "00112233", "300501"]) {
      await expect(
        ctrl.completeField("f1", "Alice", {
          documentBytes: doc,
          pkcs7Hook: async () => ({ pkcs7Hex: badHex }),
        }),
      ).rejects.toThrow(VellumError);
      const snap = ctrl.getSnapshot();
      expect(snap.fields[0]?.signedAt).toBeUndefined();
      expect(snap.fields[0]?.pkcs7Hex).toBeUndefined();
      expect(snap.fields[0]?.value).toBeUndefined();
      expect(snap.isComplete).toBe(false);
    }

    await expect(
      ctrl.completeField("f1", "Alice", {
        documentBytes: doc,
        timeoutMs: 25,
        pkcs7Hook: () => new Promise(() => {}),
      }),
    ).rejects.toThrow(/timed out/i);

    const ac = new AbortController();
    const cancelTask = ctrl.completeField("f1", "Alice", {
      documentBytes: doc,
      signal: ac.signal,
      pkcs7Hook: async (req) =>
        new Promise((_resolve, reject) => {
          req.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    setTimeout(() => ac.abort(), 15);
    await expect(cancelTask).rejects.toThrow(/aborted/i);

    const afterFailures = ctrl.getSnapshot();
    expect(afterFailures.fields[0]?.signedAt).toBeUndefined();
    expect(afterFailures.completedCount).toBe(0);
    expect(afterFailures.activeSignerId).toBe("s1");

    const completed = await ctrl.completeField("f1", "Alice", {
      documentBytes: doc,
      pkcs7Hook: async () => ({ pkcs7Hex: `  ${bytesToHex(VALID_DER)}  ` }),
    });
    expect(completed.signedAt).toBeTruthy();
    expect(completed.pkcs7Hex).toBe(bytesToHex(VALID_DER));
    expect(ctrl.getSnapshot().isComplete).toBe(true);
  });
});

describe("Phase 93-2 — #1329 DSS merge, sequential LTV, TSA digest & timeout verification", () => {
  it("merges two sequential LTV/DSS increments and preserves prior certs, OCSPs, CRLs, and /VRI", () => {
    const cert1 = new Uint8Array([0x30, 0x03, 1, 1, 1]);
    const ocsp1 = new Uint8Array([0x30, 0x03, 2, 2, 2]);
    const crl1 = new Uint8Array([0x30, 0x03, 3, 3, 3]);
    const cert2 = new Uint8Array([0x30, 0x03, 4, 4, 4]);
    const ocsp2 = new Uint8Array([0x30, 0x03, 5, 5, 5]);
    const crl2 = new Uint8Array([0x30, 0x03, 6, 6, 6]);

    const base = makeSimplePdf(" /DSS << /VRI << /ABC << /Cert [99 0 R] >> >> >>");
    const first = appendPadesLtvDssIncrement(base, {
      certs: [cert1],
      ocsps: [ocsp1],
      crls: [crl1],
    });
    const second = appendPadesLtvDssIncrement(first, {
      certs: [cert2],
      ocsps: [ocsp2],
      crls: [crl2],
    });

    const dss = readLatestDss(second);
    expect(dss.fields.get("VRI")).toContain("/ABC");
    expect(dss.certs).toEqual([cert1, cert2]);
    expect(dss.ocsps).toEqual([ocsp1, ocsp2]);
    expect(dss.crls).toEqual([crl1, crl2]);
  });

  it("rejects mismatched/unverified/timed-out/aborted TSA responses without marking ltvEnabled", async () => {
    const expectedHex = "a".repeat(64);
    const wrongHex = "b".repeat(64);

    const mismatched = await enrichSignatureReportWithLtv(makeBaseReport(), {
      hasDss: true,
      timestampProvider: {
        requestTimestamp: async () => ({
          genTime: "2026-12-27T00:00:00Z",
          digestAlgorithm: "SHA-256",
          messageImprintHex: wrongHex,
        }),
      },
    });
    expect(mismatched.signatures[0]?.timestampToken).toBeNull();
    expect(mismatched.signatures[0]?.timestampError).toBe("tsa_digest_mismatch");
    expect(mismatched.signatures[0]?.ltvEnabled).toBe(false);

    const wrongDerImprint = await enrichSignatureReportWithLtv(makeBaseReport(), {
      hasDss: true,
      timestampProvider: {
        requestTimestamp: async () => ({
          genTime: "2026-12-27T00:00:00Z",
          digestAlgorithm: "SHA-256",
          tokenDer: makeRfc3161TokenDer(wrongHex),
        }),
      },
    });
    expect(wrongDerImprint.signatures[0]?.timestampError).toBe("tsa_digest_mismatch");
    expect(wrongDerImprint.signatures[0]?.ltvEnabled).toBe(false);

    const timedOut = await enrichSignatureReportWithLtv(makeBaseReport(), {
      hasDss: true,
      timestampTimeoutMs: 25,
      timestampProvider: { requestTimestamp: () => new Promise(() => {}) },
    });
    expect(timedOut.signatures[0]?.timestampError).toBe("tsa_timeout");
    expect(timedOut.signatures[0]?.ltvEnabled).toBe(false);

    const verified = await enrichSignatureReportWithLtv(makeBaseReport(), {
      hasDss: true,
      requireTimestampDigestMatch: true,
      timestampProvider: {
        requestTimestamp: async () => ({
          genTime: "2026-12-27T00:00:00Z",
          digestAlgorithm: "SHA-256",
          tokenDer: makeRfc3161TokenDer(expectedHex),
        }),
      },
    });
    expect(verified.signatures[0]?.timestampError).toBeUndefined();
    expect(verified.signatures[0]?.ltvEnabled).toBe(true);
  });

  it("embeds DocTimeStamp only when RFC 3161 imprint matches final saved bytes", async () => {
    const base = makeSimplePdf();
    const beforeCopy = base.slice();

    expect(() =>
      appendPadesLtvDssIncrement(base, {
        timestampTokenDer: makeRfc3161TokenDer("c".repeat(64)),
      }),
    ).toThrow(/message imprint/i);
    expect(base).toEqual(beforeCopy);

    const ok = await appendPadesLtvDssIncrementWithTimestamp(
      base,
      { certs: [new Uint8Array([0x30, 0x03, 9, 8, 7])] },
      {
        digestAlgorithm: "SHA-256",
        placeholderBytes: 256,
        timestampProvider: {
          requestTimestamp: async (digestHex, alg) => ({
            genTime: "2026-12-27T00:00:00Z",
            digestAlgorithm: alg,
            tokenDer: makeRfc3161TokenDer(digestHex),
          }),
        },
      },
    );
    expect(ok.ltvComplete).toBe(true);
    const covered = concatBytes([
      ok.bytes.subarray(ok.byteRange[0], ok.byteRange[0] + ok.byteRange[1]),
      ok.bytes.subarray(ok.byteRange[2], ok.byteRange[2] + ok.byteRange[3]),
    ]);
    expect(bytesToHex(sha256Bytes(covered))).toBe(ok.digestHex);

    await expect(
      appendPadesLtvDssIncrementWithTimestamp(
        base,
        {},
        {
          timeoutMs: 20,
          timestampProvider: { requestTimestamp: () => new Promise(() => {}) },
        },
      ),
    ).rejects.toThrow(/timed out/i);
  });
});

describe("Phase 93-2 — #1623 exact current document state & page content integrity", () => {
  it("signs and double-applies LTV on a multi-save PDF preserving latest page count and contents", async () => {
    const c1v1 = "BT /F1 12 Tf 72 720 Td (Rev1 Page1) Tj ET";
    const c1v2 = "BT /F1 12 Tf 72 720 Td (Rev2 Page1 Final) Tj ET";
    const c2v2 = "BT /F1 12 Tf 72 720 Td (Rev2 Page2) Tj ET";
    const c2v3 = "BT /F1 12 Tf 72 720 Td (Rev3 Page2 Final) Tj ET";

    const rev1 = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>" },
      { id: 4, body: `<< /Length ${c1v1.length} >>\nstream\n${c1v1}\nendstream` },
    ]);
    const prev1 = [...decodeRawLatin1(rev1).matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1];

    const rev2 = appendClassicRevision(
      rev1,
      [
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>" },
        { id: 4, body: `<< /Length ${c1v2.length} >>\nstream\n${c1v2}\nendstream` },
        { id: 5, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>" },
        { id: 6, body: `<< /Length ${c2v2.length} >>\nstream\n${c2v2}\nendstream` },
      ],
      { prevXref: Number(prev1), size: 7 },
    );
    const prev2 = [...decodeRawLatin1(rev2).matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1];

    const rev3 = appendClassicRevision(
      rev2,
      [
        { id: 6, body: `<< /Length ${c2v3.length} >>\nstream\n${c2v3}\nendstream` },
        { id: 7, body: "<< /Title (Multi-Save Contract) >>" },
      ],
      { prevXref: Number(prev2), size: 8, extraTrailer: " /Info 7 0 R" },
    );

    const stateBefore = capturePdfDocumentState(rev3);
    expect(stateBefore.pageCount).toBe(2);

    const signed = await signPdfBytes(rev3, {
      pageIndex: 1,
      fieldName: "MultiSaveSig",
      externalSigner: () => VALID_DER,
    });
    const stateSigned = capturePdfDocumentState(signed.bytes);
    expect(stateSigned.pageCount).toBe(2);
    expect(stateSigned.pages.map((p) => p.contentHashHex)).toEqual(
      stateBefore.pages.map((p) => p.contentHashHex),
    );

    const ltv1 = appendPadesLtvDssIncrement(signed.bytes, {
      certs: [new Uint8Array([0x30, 0x03, 1, 2, 3])],
    });
    const ltv2 = appendPadesLtvDssIncrement(ltv1, {
      certs: [new Uint8Array([0x30, 0x03, 4, 5, 6])],
    });
    const stateFinal = capturePdfDocumentState(ltv2);
    expect(stateFinal.pageCount).toBe(2);
    expect(stateFinal.pages.map((p) => p.contentHashHex)).toEqual(
      stateBefore.pages.map((p) => p.contentHashHex),
    );
    expect(readLatestDss(ltv2).certs).toHaveLength(2);
  });

  it("throws VellumError and preserves original when document state is indeterminate", async () => {
    const missingStartXref = encodeRawLatin1(
      "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n%%EOF\n",
    );
    const badStartXref = encodeRawLatin1(
      `${decodeRawLatin1(makeSimplePdf()).replace(/startxref\s+\d+/, "startxref\n999999")}`,
    );
    const badCount = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 2 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>" },
    ]);
    const danglingContents = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 99 0 R >>" },
    ]);
    const missingPages = buildClassicPdf([{ id: 1, body: "<< /Type /Catalog >>" }]);
    const baseText = decodeRawLatin1(makeSimplePdf());
    const baseXref = Number(/startxref\s+(\d+)/.exec(baseText)?.[1]);
    const cyclicPrev = encodeRawLatin1(
      baseText.replace(/trailer\n<< ([^>]*) >>/, `trailer\n<< $1 /Prev ${baseXref} >>`),
    );
    const duplicateRoot = encodeRawLatin1(
      baseText.replace(/\/Root 1 0 R/, "/Root 1 0 R /Root 1 0 R"),
    );

    for (const invalid of [
      missingStartXref,
      badStartXref,
      badCount,
      danglingContents,
      missingPages,
      cyclicPrev,
      duplicateRoot,
    ]) {
      const copy = invalid.slice();
      await expect(signPdfBytes(invalid, { externalSigner: () => VALID_DER })).rejects.toThrow(
        VellumError,
      );
      expect(() => appendPadesLtvDssIncrement(invalid, {})).toThrow(VellumError);
      expect(invalid).toEqual(copy);
    }

    const danglingDss = makeSimplePdf(" /DSS 77 0 R");
    expect(() => appendPadesLtvDssIncrement(danglingDss, {})).toThrow(VellumError);

    const staleTsReport = await enrichSignatureReportWithLtv(
      makeBaseReport({
        ltvEnabled: true,
        timestampToken: { genTime: "2020-01-01T00:00:00Z", digestAlgorithm: "SHA-256" },
      }),
      {
        hasDss: true,
        timestampTimeoutMs: 20,
        timestampProvider: { requestTimestamp: () => new Promise(() => {}) },
      },
    );
    expect(staleTsReport.signatures[0]?.timestampToken).toBeNull();
    expect(staleTsReport.signatures[0]?.timestampError).toBe("tsa_timeout");
    expect(staleTsReport.signatures[0]?.ltvEnabled).toBe(false);

    const base = makeSimplePdf();
    const before = capturePdfDocumentState(base);
    const altered = { ...before, pageCount: 2 };
    expect(() => assertDocumentStatePreserved(before, altered, base, base, "test")).toThrow(
      /page count/i,
    );
  });
});
