import { describe, expect, it } from "vitest";
import { parseDicomPart10 } from "../src/adapters/dicom-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { parseDxfDocument } from "../src/adapters/dxf-adapter.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
} from "../src/adapters/office-zip.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { handlePdfWorkerOffloadOp } from "../src/worker/pdf-worker-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { WorkerResponse } from "../src/worker/protocol.js";

function dicomTag(g: number, e: number, vr: string, payload: Uint8Array): Uint8Array {
  const longVr = ["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"].includes(vr);
  const hLen = longVr ? 12 : 8;
  const pLen = payload.byteLength % 2 === 1 ? payload.byteLength + 1 : payload.byteLength;
  const out = new Uint8Array(hLen + pLen);
  const v = new DataView(out.buffer);
  v.setUint16(0, g, true);
  v.setUint16(2, e, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  if (longVr) {
    v.setUint32(8, pLen, true);
    out.set(payload, 12);
  } else {
    v.setUint16(6, pLen, true);
    out.set(payload, 8);
  }
  return out;
}

function us(val: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, true);
  return b;
}

function buildDicom(parts: Uint8Array[]): Uint8Array {
  const p = new Uint8Array(132);
  p.set(new TextEncoder().encode("DICM"), 128);
  const out = new Uint8Array(132 + parts.reduce((s, x) => s + x.byteLength, 0));
  out.set(p, 0);
  let off = 132;
  for (const x of parts) {
    out.set(x, off);
    off += x.byteLength;
  }
  return out;
}

async function makeDeflatedZip(
  entries: Array<{ name: string; data: Uint8Array }>,
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of entries) {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(item.data.byteLength);
    copy.set(item.data);
    await writer.write(copy);
    await writer.close();
    const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
    const nameBytes = enc.encode(item.name);

    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, item.data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, item.data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lfh, compressed);
    cdParts.push(cd);
    offset += lfh.byteLength + compressed.byteLength;
  }

  const cdLen = cdParts.reduce((s, c) => s + c.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdLen, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdLen + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

describe("Batch 8a security regressions (#521, #531, #543, #595)", () => {
  it("#521 enforces shared ZIP_MAX_TOTAL_BYTES budget across archive entries", async () => {
    const budget = createZipReadBudget(150);
    const smallZip = buildStoredZip([
      { name: "a.bin", data: new Uint8Array(100) },
      { name: "b.bin", data: new Uint8Array(100) },
    ]);
    const [entry0, entry1] = listZipEntries(smallZip);
    if (!entry0 || !entry1) throw new Error("Expected two ZIP entries");
    expect((await readZipEntryBytes(smallZip, entry0, { budget })).byteLength).toBe(100);
    await expect(readZipEntryBytes(smallZip, entry1, { budget })).rejects.toThrowError(
      /maximum decompressed size limit/,
    );

    // Real PPTX bomb: 5 x 28MB = 140MB > 128MB ZIP_MAX_TOTAL_BYTES (each under 32MB per-entry cap)
    const bigChunk = new Uint8Array(28 * 1024 * 1024);
    const bombPptx = await makeDeflatedZip([
      { name: "ppt/media/img1.bin", data: bigChunk },
      { name: "ppt/media/img2.bin", data: bigChunk },
      { name: "ppt/media/img3.bin", data: bigChunk },
      { name: "ppt/media/img4.bin", data: bigChunk },
      { name: "ppt/media/img5.bin", data: bigChunk },
    ]);
    await expect(parsePptxArchive(bombPptx, "bomb.pptx")).rejects.toThrowError(
      /maximum decompressed size limit/,
    );
  });

  it("#531 scrubs redacted AcroForm field values during optimizeDocument and convertToPdfA2b", () => {
    const objs = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
      "4 0 obj\n<< /Fields [5 0 R] >>\nendobj\n",
      "5 0 obj\n<< /FT /Ch /T (secret_combo) /V (SECRET123) /DV (SECRET123) /Kids [6 0 R] >>\nendobj\n",
      "6 0 obj\n<< /Type /Annot /Subtype /Widget /Parent 5 0 R >>\nendobj\n",
    ];
    let pdf = "%PDF-1.7\n";
    const offs = [0];
    for (const o of objs) {
      offs.push(pdf.length);
      pdf += o;
    }
    const xref = pdf.length;
    pdf += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < offs.length; i++) pdf += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const pdfBytes = encodeRawLatin1(pdf);

    const mockRuntime = {
      getCore: () => null,
      readDocBytes: () => pdfBytes,
    } as unknown as PdfiumRuntime;
    const redacted = new Set(["secret_combo"]);

    const posted: WorkerResponse[] = [];
    handlePdfWorkerOffloadOp(
      mockRuntime,
      { id: 1, type: "optimizeDocument" },
      (m) => posted.push(m),
      redacted,
    );
    const optMsg = posted[0];
    expect(optMsg?.ok && optMsg.type === "optimizeDocument").toBe(true);
    if (optMsg?.ok && optMsg.type === "optimizeDocument") {
      expect(decodeRawLatin1(new Uint8Array(optMsg.pdfBytes))).not.toContain("SECRET123");
    }

    handlePdfWorkerOffloadOp(
      mockRuntime,
      { id: 2, type: "convertToPdfA2b" },
      (m) => posted.push(m),
      redacted,
    );
    const pdfaMsg = posted[1];
    expect(pdfaMsg?.ok && pdfaMsg.type === "convertToPdfA2b").toBe(true);
    if (pdfaMsg?.ok && pdfaMsg.type === "convertToPdfA2b") {
      expect(decodeRawLatin1(new Uint8Array(pdfaMsg.pdfBytes))).not.toContain("SECRET123");
    }
  });

  it("#543 blocks exponential DXF block expansion bombs while keeping normal blocks working", () => {
    const blocks: string[] = [
      "0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK",
    ];
    for (let i = 1; i <= 7; i++) {
      const inserts = Array.from({ length: 8 }, () => `0\nINSERT\n2\nB${i - 1}\n10\n0\n20\n0`).join(
        "\n",
      );
      blocks.push(`0\nBLOCK\n2\nB${i}\n10\n0\n20\n0\n${inserts}\n0\nENDBLK`);
    }
    const bombDxf = [
      "0\nSECTION\n2\nBLOCKS",
      ...blocks,
      "0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB7\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF",
    ].join("\n");
    expect(() => parseDxfDocument(bombDxf)).toThrowError(/entity limit/i);

    const normalDxf =
      "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB0\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF";
    expect(parseDxfDocument(normalDxf).entities).toHaveLength(1);
  });

  it("#595 rejects zero-dimension and excessive-frame DICOM files immediately", () => {
    const enc = new TextEncoder();
    const zeroRowDicom = buildDicom([
      dicomTag(0x0002, 0x0010, "UI", enc.encode("1.2.840.10008.1.2.1")),
      dicomTag(0x0028, 0x0010, "US", us(0)),
      dicomTag(0x0028, 0x0011, "US", us(16)),
      dicomTag(0x0028, 0x0002, "US", us(1)),
      dicomTag(0x0028, 0x0004, "CS", enc.encode("MONOCHROME2")),
      dicomTag(0x0028, 0x0008, "IS", enc.encode("1000000")),
      dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array(0)),
    ]);
    expect(() => parseDicomPart10(zeroRowDicom)).toThrowError(/positive/i);

    const tooManyFrames = buildDicom([
      dicomTag(0x0002, 0x0010, "UI", enc.encode("1.2.840.10008.1.2.1")),
      dicomTag(0x0028, 0x0010, "US", us(1)),
      dicomTag(0x0028, 0x0011, "US", us(1)),
      dicomTag(0x0028, 0x0002, "US", us(1)),
      dicomTag(0x0028, 0x0004, "CS", enc.encode("MONOCHROME2")),
      dicomTag(0x0028, 0x0008, "IS", enc.encode("5000")),
      dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array(5000)),
    ]);
    expect(() => parseDicomPart10(tooManyFrames)).toThrowError(/NumberOfFrames/i);
  });
});
