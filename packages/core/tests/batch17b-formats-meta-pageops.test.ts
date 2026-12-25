import { describe, expect, it, vi } from "vitest";
import { extractDicomFrames } from "../src/adapters/dicom-pixel.js";
import { decodeDxfBytes } from "../src/adapters/dxf-bulge.js";
import { parseEmailBytes } from "../src/adapters/email-parser.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import {
  ensureAcroFormInPdf,
  offsetOutlineItems,
  remapOutlineForExtractedPages,
} from "../src/worker/pdf-merge-meta.js";
import { mergePdfDocument } from "../src/worker/pdfium-page-ops.js";

function makeZipDocxBytes(): Uint8Array {
  const name = new TextEncoder().encode("word/document.xml");
  const body = new TextEncoder().encode("<w:document/>");
  const localSize = 30 + name.length + body.length;
  const cdSize = 46 + name.length;
  const out = new Uint8Array(localSize + cdSize + 22);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint32(18, body.length, true);
  dv.setUint32(22, body.length, true);
  dv.setUint16(26, name.length, true);
  out.set(name, 30);
  out.set(body, 30 + name.length);
  const cd = localSize;
  dv.setUint32(cd, 0x02014b50, true);
  dv.setUint16(cd + 4, 20, true);
  dv.setUint16(cd + 6, 20, true);
  dv.setUint32(cd + 20, body.length, true);
  dv.setUint32(cd + 24, body.length, true);
  dv.setUint16(cd + 28, name.length, true);
  out.set(name, cd + 46);
  const eocd = cd + cdSize;
  dv.setUint32(eocd, 0x06054b50, true);
  dv.setUint16(eocd + 8, 1, true);
  dv.setUint16(eocd + 10, 1, true);
  dv.setUint32(eocd + 12, cdSize, true);
  dv.setUint32(eocd + 16, cd, true);
  return out;
}

function makeMinimalPdf(extraCatalog = "", extraObj = ""): Uint8Array {
  const objs = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${extraCatalog}>>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`,
  ];
  if (extraObj) objs.push(extraObj);
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Batch 17b: loader, EML, encrypted meta, merge/extract, fonts, DXF & DICOM", () => {
  it("#519: handles extensionless URL w/ Content-Disposition, #fragment, octet-stream Blob, and encoded name", async () => {
    const docxBytes = makeZipDocxBytes();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/download")) {
        return new Response(docxBytes, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": 'attachment; filename="c.docx"',
          },
        });
      }
      return new Response(docxBytes, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const r1 = await resolveDocumentSource("https://example.com/download?id=5", {
        enableRangeStreaming: false,
      });
      expect(r1.fileName).toBe("c.docx");
      expect(r1.mimeType).toContain("wordprocessingml");

      const r2 = await resolveDocumentSource("https://example.com/a.docx#page=2", {
        enableRangeStreaming: false,
      });
      expect(r2.fileName).toBe("a.docx");
      expect(r2.mimeType).toContain("wordprocessingml");

      const r3 = await resolveDocumentSource(
        new Blob([docxBytes], { type: "application/octet-stream" }),
      );
      expect(r3.mimeType).toContain("wordprocessingml");

      const r4 = await resolveDocumentSource("https://example.com/%EA%B3%84%EC%95%BD.docx", {
        enableRangeStreaming: false,
      });
      expect(r4.fileName).toBe("계약.docx");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("#526: preserves trailing UTF-8 byte 0xA0 in '검토' for subject, single-part, and multipart EML", () => {
    const enc = new TextEncoder();
    const single = enc.encode(
      "Subject: 검토\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n검토",
    );
    const p1 = parseEmailBytes(single);
    expect(p1.subject).toBe("검토");
    expect(p1.bodyText).toBe("검토");

    const multi = enc.encode(
      [
        "Subject: 검토",
        'Content-Type: multipart/mixed; boundary="b1"',
        "",
        "--b1",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        "검토",
        "--b1--",
      ].join("\r\n"),
    );
    const p2 = parseEmailBytes(multi);
    expect(p2.subject).toBe("검토");
    expect(p2.bodyText).toBe("검토");

    const ctrl = enc.encode("Subject: 확인\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n확인");
    expect(parseEmailBytes(ctrl).subject).toBe("확인");
    expect(parseEmailBytes(ctrl).bodyText).toBe("확인");
  });

  it("#534: extractPdfLayers and extractPdfAttachments return [] on encrypted raw bytes", async () => {
    const plain = makeMinimalPdf(
      "/OCProperties << /OCGs [4 0 R] /D << /Order [4 0 R] >> >>",
      "4 0 obj\n<< /Type /OCG /Name (Secret) >>\nendobj\n",
    );
    expect(extractPdfLayers(plain).map((l) => l.name)).toEqual(["Secret"]);
    const encrypted = encryptPdfBytes(plain, { userPassword: "pw" }).bytes;
    expect(extractPdfLayers(encrypted)).toEqual([]);
    expect(await extractPdfAttachments(encrypted)).toEqual([]);
  });

  it("#579: ensures /AcroForm registration, disambiguates duplicate field names, offsets/remaps outlines, and rejects encrypted merge", () => {
    const withWidgets = makeMinimalPdf(
      "",
      "4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) >>\nendobj\n5 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) >>\nendobj\n",
    );
    const patched = new TextDecoder("latin1").decode(ensureAcroFormInPdf(withWidgets));
    expect(patched).toContain("/AcroForm");
    expect(patched).toContain("4 0 R 5 0 R");
    expect(patched).toContain("/T (name_2)");

    const tree = [
      {
        title: "Ch1",
        pageIndex: 0,
        children: [{ title: "Sec1", pageIndex: 2, children: [] }],
      },
      { title: "Ch2", pageIndex: 1, children: [] },
    ];
    expect(offsetOutlineItems(tree, 5)[0]?.children[0]?.pageIndex).toBe(7);
    expect(remapOutlineForExtractedPages(tree, [2, 1])).toEqual([
      {
        title: "Ch1",
        pageIndex: null,
        children: [{ title: "Sec1", pageIndex: 0, children: [] }],
      },
      { title: "Ch2", pageIndex: 1, children: [] },
    ]);

    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mockPdfium = {
      HEAPU8: new Uint8Array(1024),
      _malloc: () => 16,
      _free: () => {},
      _FPDF_LoadMemDocument: () => 0,
      _FPDF_GetLastError: () => 4,
    } as never;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
    expect(() => mergePdfDocument(mockPdfium, 1, new Uint8Array([1, 2, 3]), 1)).toThrow(
      /password-protected/,
    );
  });

  it("#581: WebFontLoader retries after transient network/500 failure and caches 404", async () => {
    let calls = 0;
    const loader = new WebFontLoader({
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) throw new Error("network down");
        if (calls === 2) return new Response("err", { status: 500 });
        return new Response(JSON.stringify({ fonts: [] }), { status: 200 });
      },
    });
    expect(await loader.loadManifest("https://fonts.example")).toBeNull();
    expect(await loader.loadManifest("https://fonts.example")).toBeNull();
    expect(await loader.loadManifest("https://fonts.example")).toEqual({
      fontList: [],
      matchPatterns: [],
    });
    expect(calls).toBe(3);

    let notFoundCalls = 0;
    const loader404 = new WebFontLoader({
      fetchImpl: async () => {
        notFoundCalls += 1;
        return new Response("missing", { status: 404 });
      },
    });
    expect(await loader404.loadManifest("https://missing.example")).toBeNull();
    expect(await loader404.loadManifest("https://missing.example")).toBeNull();
    expect(notFoundCalls).toBe(1);
  });

  it("#594: decodes AC1027/AC1032 DXF as UTF-8 even when $DWGCODEPAGE is ANSI_949", () => {
    const enc = new TextEncoder();
    const ac1027 = enc.encode(
      "0\r\nSECTION\r\n2\r\nHEADER\r\n9\r\n$ACADVER\r\n1\r\nAC1027\r\n9\r\n$DWGCODEPAGE\r\n3\r\nANSI_949\r\n0\r\nENDSEC\r\n1층 평면도",
    );
    expect(decodeDxfBytes(ac1027).text).toContain("1층 평면도");

    const ac1032 = enc.encode(
      "0\r\nSECTION\r\n2\r\nHEADER\r\n9\r\n$ACADVER\r\n1\r\nAC1032\r\n9\r\n$DWGCODEPAGE\r\n3\r\nANSI_949\r\n0\r\nENDSEC\r\n1층 평면도",
    );
    expect(decodeDxfBytes(ac1032).text).toContain("1층 평면도");
  });

  it("#596: extracts 32-bit DICOM values accurately and rejects unsupported bit depths", () => {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, 100_000, true);
    dv.setUint32(4, 200_000, true);
    const frames = extractDicomFrames(
      new Uint8Array(buf),
      true,
      {
        rows: 1,
        columns: 2,
        bitsAllocated: 32,
        bitsStored: 32,
        highBit: 31,
        pixelRepresentation: 0,
        samplesPerPixel: 1,
        planarConfiguration: 0,
        photometricInterpretation: "MONOCHROME2",
        rescaleSlope: 1,
        rescaleIntercept: 0,
      },
      1,
    );
    expect(Array.from(frames[0] ?? [])).toEqual([100_000, 200_000]);

    expect(() =>
      extractDicomFrames(
        new Uint8Array(4),
        true,
        {
          rows: 1,
          columns: 2,
          bitsAllocated: 1,
          bitsStored: 1,
          highBit: 0,
          pixelRepresentation: 0,
          samplesPerPixel: 1,
          planarConfiguration: 0,
          photometricInterpretation: "MONOCHROME2",
          rescaleSlope: 1,
          rescaleIntercept: 0,
        },
        1,
      ),
    ).toThrow(/Unsupported DICOM BitsAllocated: 1/);
  });
});
