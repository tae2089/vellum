import { describe, expect, it } from "vitest";
import { koMessages } from "../src/i18n.js";
import { formatOfficeWarning } from "../src/i18n-warnings-ko.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { scrubAndVerifyPostRedaction } from "../src/worker/pdf-redact-post-wasm-bridge.js";
import { scanRemainingPdfLocations } from "../src/worker/pdf-redact-remaining-scan.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function buildClassicPdf(objs: string[]): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function streamObj(dictExtra: string, data: string): string {
  return `<< /Length ${data.length} ${dictExtra} >>\nstream\n${data}\nendstream`;
}

function decompressAllStreamsText(pdfBytes: Uint8Array): string {
  const parts: string[] = [decodeRawLatin1(pdfBytes)];
  for (const obj of parseIndirectObjects(pdfBytes)) {
    const split = splitObjectStream(obj.bodyBytes);
    if (!split) continue;
    const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, split.dictEnd));
    const raw = obj.bodyBytes.subarray(split.dataStart, split.dataEnd);
    const decoded = /\/FlateDecode\b|\/Fl\b/.test(dict)
      ? zlibInflateSync(raw, 16 * 1024 * 1024)
      : raw;
    if (decoded) parts.push(decodeRawLatin1(decoded));
  }
  return parts.join("\n");
}

function makeFakeRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule | null,
  initial: Uint8Array,
): { runtime: PdfiumRuntime; getBytes: () => Uint8Array } {
  let live = initial;
  let loaded = loadPdfBytesHandle(pdfium, live);
  const pages = () => {
    const count = pdfium._FPDF_GetPageCount(loaded.docHandle);
    return Array.from({ length: count }, (_, index) => {
      const p = pdfium._FPDF_LoadPage(loaded.docHandle, index);
      const w = pdfium._FPDF_GetPageWidthF(p);
      const h = pdfium._FPDF_GetPageHeightF(p);
      pdfium._FPDF_ClosePage(p);
      return { index, width: w, height: h, rotation: 0 as const };
    });
  };
  const runtime = {
    requireDoc: () => ({
      pdfium,
      docHandle: loaded.docHandle,
      pages: pages(),
      pageCount: pages().length,
    }),
    readDocBytes: () => live,
    getCore: () => core,
    getPassword: () => undefined,
    requireStore: () => {
      throw new Error("no store");
    },
    reloadPdfBytesPreservingState: (next: Uint8Array) => {
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
      live = next;
      loaded = loadPdfBytesHandle(pdfium, live, undefined, true);
    },
    assertNotCorrupted: () => {},
    markDirty: () => {},
    invalidateSearchIndex: () => {},
    refreshDocumentInfo: () => ({}),
    replaceStoreHandle: () => {},
    close: () => {
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
    },
  } as unknown as PdfiumRuntime;
  return { runtime, getBytes: () => live };
}

describe("tiling pattern redaction cleanup and reporting (#3991)", () => {
  it("reports surviving pattern locations in TS fallback and localizes ko/en warnings without leaking text", () => {
    const pat = streamObj(
      "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F0 6 0 R >> >>",
      "BT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET",
    );
    const pdf = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
      streamObj("", "/Pattern cs /P1 scn 10 10 120 40 re f"),
      pat,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]);
    const locs = scanRemainingPdfLocations(pdf, ["SECRETPAT"]);
    expect(locs).toEqual([{ kind: "pattern", pageIndex: 0 }]);
    const ko = formatOfficeWarning(
      "Redacted information may remain in a pattern on page 1.",
      koMessages.ui,
    );
    expect(ko).toBe("1쪽 무늬에 삭제한 정보가 남아 있을 수 있습니다.");
    expect(ko).not.toContain("SECRETPAT");
  });

  it.skipIf(!HAS_WASM)(
    "removes SECRETPAT from saved PDF when the tiling-pattern rect is fully redacted",
    async () => {
      const { pdfium, core } = await loadWasm();
      const pat = streamObj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F0 6 0 R >> >>",
        "BT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET",
      );
      const pdf = buildClassicPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
        streamObj("", "/Pattern cs /P1 scn 20 80 120 40 re f"),
        pat,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      ]);
      const { runtime, getBytes } = makeFakeRuntime(pdfium, core, pdf);
      try {
        const result = executeWorkerRedactionsAtomic(
          {
            runtime,
            redactedFieldNames: new Set(),
            redactedAnnotNames: new Set(),
            onAnnotationsChanged: () => {},
          },
          [{ pageIndex: 0, rect: { x: 0.05, y: 0.35, width: 0.7, height: 0.3 } }],
        );
        expect(result.pagesModified).toBe(1);
        const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
        const decompressed = decompressAllStreamsText(saved);
        expect(decompressed).not.toContain("SECRETPAT");
        expect(decompressAllStreamsText(getBytes())).not.toContain("SECRETPAT");
        expect(result.warnings?.join("\n") ?? "").not.toContain("SECRETPAT");
      } finally {
        runtime.close();
      }
    },
  );

  it.skipIf(!HAS_WASM)(
    "reports pattern location when the same pattern remains in an unredacted region or Form XObject",
    async () => {
      const { pdfium, core } = await loadWasm();
      const pat = streamObj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F0 6 0 R >> >>",
        "BT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET",
      );
      const pdf = buildClassicPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
        streamObj("", "q 0 0 0 rg 10 10 80 30 re f Q"),
        pat,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 8 0 R /Resources << /Pattern << /P2 5 0 R >> >> >>",
        streamObj("", "/Pattern cs /P2 scn 20 80 120 40 re f"),
      ]);
      const res = scrubAndVerifyPostRedaction(
        pdf,
        {
          scrubSideCopies: true,
          redactedTokens: ["SECRETPAT"],
          scanRemainingLocations: true,
        },
        core ?? undefined,
      );
      expect(res.remainingLocations).toEqual([{ kind: "pattern", pageIndex: 1 }]);
      expect(res.warnings.join("\n")).not.toContain("SECRETPAT");
      expect(pdfium).toBeTruthy();
    },
  );

  function encodeAscii85(data: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      const chunk = data.subarray(i, Math.min(i + 4, data.length));
      if (chunk.length === 4 && chunk.every((b) => b === 0)) {
        out.push(0x7a);
        continue;
      }
      let val =
        (((chunk[0] ?? 0) << 24) |
          ((chunk[1] ?? 0) << 16) |
          ((chunk[2] ?? 0) << 8) |
          (chunk[3] ?? 0)) >>>
        0;
      const digits = [0, 0, 0, 0, 0];
      for (let d = 4; d >= 0; d--) {
        digits[d] = 33 + (val % 85);
        val = Math.floor(val / 85);
      }
      for (let j = 0; j < chunk.length + 1; j++) out.push(digits[j] ?? 0);
    }
    out.push(0x7e, 0x3e);
    return Uint8Array.from(out);
  }

  function encodeLzwLiterals(data: Uint8Array): Uint8Array {
    let bits = 0;
    let bitCount = 0;
    const out: number[] = [];
    const push9 = (code: number) => {
      bits = (bits << 9) | code;
      bitCount += 9;
      while (bitCount >= 8) {
        bitCount -= 8;
        out.push((bits >> bitCount) & 0xff);
      }
    };
    push9(256);
    for (let i = 0; i < data.length; i++) {
      if (i > 0 && i % 200 === 0) push9(256);
      push9(data[i] ?? 0);
    }
    push9(257);
    if (bitCount > 0) out.push((bits << (8 - bitCount)) & 0xff);
    return Uint8Array.from(out);
  }

  function buildBinaryPdf(objs: Uint8Array[]): Uint8Array {
    const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.4\n")];
    let pos = chunks[0].byteLength;
    const offs: string[] = [];
    objs.forEach((body, idx) => {
      offs.push(String(pos).padStart(10, "0"));
      const head = encodeRawLatin1(`${idx + 1} 0 obj\n`);
      const tail = encodeRawLatin1("\nendobj\n");
      chunks.push(head, body, tail);
      pos += head.byteLength + body.byteLength + tail.byteLength;
    });
    const xref = pos;
    let trailer = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    trailer += offs.map((o) => `${o} 00000 n \n`).join("");
    trailer += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    chunks.push(encodeRawLatin1(trailer));
    return concatBytes(chunks);
  }

  function streamObjBytes(extra: string, data: Uint8Array): Uint8Array {
    return concatBytes([
      encodeRawLatin1(`<< /Length ${data.byteLength} ${extra} >>\nstream\n`),
      data,
      encodeRawLatin1("\nendstream"),
    ]);
  }

  it.skipIf(!HAS_WASM)(
    "matches Rust WASM & TS fallback for Korean /ToUnicode CMap (local & inherited) and ASCII85/LZW/chained filters (#4039)",
    async () => {
      const { core } = await loadWasm();
      const cmap =
        "/CIDInit /ProcSet findresource begin\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n3 beginbfchar\n<0001> <D64D>\n<0002> <AE38>\n<0003> <B3D9>\nendbfchar\nendcmap";
      const localPat = streamObj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Resources << /Font << /F1 6 0 R >> >>",
        "BT /F1 16 Tf 10 10 Td <000100020003> Tj ET",
      );
      const inheritedPat = streamObj(
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40",
        "BT /F1 16 Tf 10 10 Td [<0001> -10 <0002> <0003>] TJ ET",
      );
      const cmapPdf = buildClassicPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
        streamObj("", "/Pattern cs /P1 scn 0 0 80 40 re f"),
        localPat,
        "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 7 0 R >>",
        streamObj("", cmap),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 9 0 R /Resources << /Font << /F1 6 0 R >> /Pattern << /P2 10 0 R >> >> >>",
        streamObj("", "/Pattern cs /P2 scn 0 0 80 40 re f"),
        inheritedPat,
      ]);
      const tsCmap = scanRemainingPdfLocations(cmapPdf, ["홍길동"]);
      const rsCmap = scrubAndVerifyPostRedaction(
        cmapPdf,
        { scrubSideCopies: true, redactedTokens: ["홍길동"], scanRemainingLocations: true },
        core ?? undefined,
      ).remainingLocations;
      const expectedCmap = [
        { kind: "pattern", pageIndex: 0 },
        { kind: "pattern", pageIndex: 1 },
      ];
      expect(tsCmap).toEqual(expectedCmap);
      expect(rsCmap).toEqual(expectedCmap);

      const raw = encodeRawLatin1("BT /F0 16 Tf 10 10 Td (SECRETPAT) Tj ET");
      const filterPdf = buildBinaryPdf([
        encodeRawLatin1("<< /Type /Catalog /Pages 2 0 R >>"),
        encodeRawLatin1("<< /Type /Pages /Kids [3 0 R 6 0 R 8 0 R] /Count 3 >>"),
        encodeRawLatin1(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 5 0 R >> >> >>",
        ),
        streamObjBytes("", encodeRawLatin1("/Pattern cs /P1 scn 0 0 80 40 re f")),
        streamObjBytes(
          "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter /ASCII85Decode",
          encodeAscii85(raw),
        ),
        encodeRawLatin1(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 7 0 R >> >> >>",
        ),
        streamObjBytes(
          "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter /LZWDecode",
          encodeLzwLiterals(raw),
        ),
        encodeRawLatin1(
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Pattern << /P1 9 0 R >> >> >>",
        ),
        streamObjBytes(
          "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 120 40] /XStep 120 /YStep 40 /Filter [/ASCII85Decode /FlateDecode]",
          encodeAscii85(zlibDeflateSync(raw)),
        ),
      ]);
      const tsFilter = scanRemainingPdfLocations(filterPdf, ["SECRETPAT"]);
      const rsFilter = scrubAndVerifyPostRedaction(
        filterPdf,
        { scrubSideCopies: true, redactedTokens: ["SECRETPAT"], scanRemainingLocations: true },
        core ?? undefined,
      ).remainingLocations;
      const expectedFilter = [
        { kind: "pattern", pageIndex: 0 },
        { kind: "pattern", pageIndex: 1 },
        { kind: "pattern", pageIndex: 2 },
      ];
      expect(tsFilter).toEqual(expectedFilter);
      expect(rsFilter).toEqual(expectedFilter);
    },
  );
});
