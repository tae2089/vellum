import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { scrubAndVerifyPostRedaction } from "../src/worker/pdf-redact-post-wasm-bridge.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function hasSwiftPdfKit(): boolean {
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildClassicPdf(objs: string[], infoObjNum = 0): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  const infoPart = infoObjNum > 0 ? ` /Info ${infoObjNum} 0 R` : "";
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${infoPart} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function buildObjStmPdf(
  compressedObjects: ReadonlyArray<{ id: number; body: string }>,
  rootId: number,
  corruptDeflate = false,
): Uint8Array {
  let header = "";
  let body = "";
  let cursor = 0;
  for (const o of compressedObjects) {
    header += `${o.id} ${cursor} `;
    body += `${o.body}\n`;
    cursor += o.body.length + 1;
  }
  const compressed = corruptDeflate
    ? Uint8Array.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff])
    : zlibDeflateSync(encodeRawLatin1(header + body));
  const stmId = Math.max(...compressedObjects.map((o) => o.id)) + 1;
  const xrefId = stmId + 1;
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.5\n")];
  const stmOffset = chunks[0].byteLength;
  const stmChunk = concatBytes([
    encodeRawLatin1(
      `${stmId} 0 obj\n<< /Type /ObjStm /N ${compressedObjects.length} /First ${header.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    encodeRawLatin1("\nendstream\nendobj\n"),
  ]);
  chunks.push(stmChunk);
  const xrefOffset = stmOffset + stmChunk.byteLength;
  const rows: number[] = [];
  const pushRow = (type: number, f2: number, f3: number) => {
    rows.push(
      type,
      (f2 >>> 24) & 0xff,
      (f2 >>> 16) & 0xff,
      (f2 >>> 8) & 0xff,
      f2 & 0xff,
      (f3 >>> 8) & 0xff,
      f3 & 0xff,
    );
  };
  const slotById = new Map(compressedObjects.map((o, idx) => [o.id, idx]));
  pushRow(0, 0, 65535);
  for (let id = 1; id <= xrefId; id++) {
    if (id === stmId) pushRow(1, stmOffset, 0);
    else if (id === xrefId) pushRow(1, xrefOffset, 0);
    else if (slotById.has(id)) pushRow(2, stmId, slotById.get(id) ?? 0);
    else pushRow(0, 0, 65535);
  }
  const xrefBytes = Uint8Array.from(rows);
  chunks.push(
    encodeRawLatin1(
      `${xrefId} 0 obj\n<< /Type /XRef /Size ${xrefId + 1} /Root ${rootId} 0 R /W [1 4 2] /Length ${xrefBytes.byteLength} >>\nstream\n`,
    ),
    xrefBytes,
    encodeRawLatin1(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
  );
  return concatBytes(chunks);
}

function buildLargeTaggedPdf(pageCount: number): Uint8Array {
  const objs: string[] = [];
  const kidRefs: string[] = [];
  const structRefs: string[] = [];
  const outlineRefs: string[] = [];
  const parentNums: string[] = [];

  objs.push(
    "<< /Type /Catalog /Pages 2 0 R /Metadata 3 0 R /Outlines 4 0 R /StructTreeRoot 5 0 R >>",
  );
  objs.push(""); // 2: Pages
  const xmp =
    "<x:xmpmeta><dc:title>&#xD64D;&#xAE38;&#xB3D9;</dc:title><dc:description>secret@example.com</dc:description><dc:subject>이산화가스 2010</dc:subject></x:xmpmeta>";
  objs.push(`<< /Type /Metadata /Subtype /XML /Length ${xmp.length} >>\nstream\n${xmp}\nendstream`);
  objs.push(""); // 4: Outlines
  objs.push(""); // 5: StructTreeRoot
  objs.push(
    `<< /Title ${encodePdfUnicodeString("홍길동 보고서")} /Author (secret@example.com) /Subject ${encodePdfUnicodeString("이산화가스 2010")} >>`,
  ); // 6: Info

  const add = (body: string) => {
    objs.push(body);
    return objs.length;
  };
  for (let p = 0; p < pageCount; p++) {
    const keepLinkId = add(
      `<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /A << /S /URI /URI (https://keep.example.org/p${p}) >> /StructParent ${p * 2} >>`,
    );
    const deadLinkId = add(
      `<< /Type /Annot /Subtype /Link /Rect [10 50 180 70] /A << /S /URI /URI (mailto:secret@example.com) >> /StructParent ${p * 2 + 1} >>`,
    );
    const pageStream = `BT /F1 12 Tf 20 100 Td (Page ${p + 1} public text) Tj ET`;
    const contentId = add(`<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream`);
    const pageId = add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents ${contentId} 0 R /Annots [${keepLinkId} 0 R] /Alt (secret@example.com) >>`,
    );
    kidRefs.push(`${pageId} 0 R`);
    const seKeepId = add(
      `<< /Type /StructElem /S /Link /P 5 0 R /K [0 << /Type /OBJR /Obj ${keepLinkId} 0 R /Pg ${pageId} 0 R >>] >>`,
    );
    const seDeadId = add(
      `<< /Type /StructElem /S /Link /P 5 0 R /K [1 << /Type /OBJR /Obj ${deadLinkId} 0 R /Pg ${pageId} 0 R >>] >>`,
    );
    structRefs.push(`${seKeepId} 0 R`, `${seDeadId} 0 R`);
    parentNums.push(`${p * 2} ${seKeepId} 0 R`, `${p * 2 + 1} ${seDeadId} 0 R`);
    outlineRefs.push(
      `${add(`<< /Title ${encodePdfUnicodeString(`홍길동과 이산 섹션 ${p + 1}`)} /Parent 4 0 R >>`)} 0 R`,
    );
  }
  const parentTreeId = add(`<< /Type /ParentTree /Nums [${parentNums.join(" ")}] >>`);
  objs[1] = `<< /Type /Pages /Kids [${kidRefs.join(" ")}] /Count ${pageCount} >>`;
  objs[3] = `<< /Type /Outlines /First ${outlineRefs[0]} /Last ${outlineRefs[outlineRefs.length - 1]} /Kids [${outlineRefs.join(" ")}] >>`;
  objs[4] = `<< /Type /StructTreeRoot /K [${structRefs.join(" ")}] /ParentTree ${parentTreeId} 0 R >>`;
  return buildClassicPdf(objs, 6);
}

describe.skipIf(!HAS_WASM)("#3968 single-pass Rust WASM post-redaction parity & benchmark", () => {
  it("matches TS on compressed /ObjStm scrub and corrupt fail-closed error (#3959)", async () => {
    const { core } = await loadWasm();
    const pdf = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 7 0 R] >> >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          id: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] /Alt (secret@example.com) >>",
        },
        {
          id: 4,
          body: "<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /NM (redact-link) /A << /S /URI /URI (mailto:secret@example.com) >> >>",
        },
        {
          id: 5,
          body: "<< /Type /Annot /Subtype /Text /Rect [10 50 40 80] /NM (redact-note) /Contents (SECRET_MEMO) >>",
        },
        {
          id: 6,
          body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (secret_field) /V (SECRET_FORM) /Rect [10 100 120 120] >>",
        },
        {
          id: 7,
          body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (keep_field) /V (KEEP_FORM) /Rect [10 140 120 160] >>",
        },
        {
          id: 8,
          body: "<< /Type /Annot /Subtype /Link /Rect [10 180 120 200] /NM (keep-link) /A << /S /URI /URI (https://keep.example.org) >> >>",
        },
      ],
      1,
    );
    const req = {
      scrubSideCopies: true,
      redactedTokens: ["secret@example.com"],
      scrubAnnots: true,
      redactedAnnotNames: ["redact-link", "redact-note"],
      redactedFieldNames: ["secret_field"],
      pruneUnreachableAnnots: true,
      verifyIntegrity: true,
      verifyTerms: ["secret@example.com", "SECRET_MEMO", "SECRET_FORM"],
    };
    const tsOut = scrubAndVerifyPostRedaction(pdf, req);
    const rsOut = scrubAndVerifyPostRedaction(pdf, req, core);
    expect(rsOut.integrity?.leakedTerms).toEqual([]);
    expect(rsOut.integrity?.leakedTerms).toEqual(tsOut.integrity?.leakedTerms);
    expect(rsOut.scrubbedAltCount).toBe(tsOut.scrubbedAltCount);
    const rsRaw = decodeRawLatin1(rsOut.bytes);
    expect(rsRaw).not.toContain("SECRET_MEMO");
    expect(rsRaw).not.toContain("SECRET_FORM");
    expect(rsRaw).toContain("https://keep.example.org");
    expect(rsRaw).toContain("KEEP_FORM");

    const corrupt = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
      ],
      1,
      true,
    );
    expect(() =>
      scrubAndVerifyPostRedaction(corrupt, { scrubAnnots: true, redactedAnnotNames: ["x"] }, core),
    ).toThrow(VellumError);
  });

  it("matches TS on 50-page tagged + bookmarked PDF and reports single-pass benchmark (#3957, #3958)", async () => {
    const { core } = await loadWasm();
    const pdf = buildLargeTaggedPdf(50);
    const req = {
      scrubSideCopies: true,
      redactedTokens: ["홍길동", "secret@example.com", "이산"],
      scrubAnnots: true,
      pruneUnreachableAnnots: true,
      verifyIntegrity: true,
      verifyTerms: ["홍길동", "secret@example.com"],
    };
    // Warm up WASM heap once before timing.
    const warmRs = scrubAndVerifyPostRedaction(pdf, req, core);
    const warmTs = scrubAndVerifyPostRedaction(pdf, req);
    expect(warmRs.integrity?.bodyLeakedTerms).toEqual([]);
    expect(warmTs.integrity?.bodyLeakedTerms).toEqual([]);
    expect(
      warmRs.integrity?.nonBodyLeaks.every((l) => l.location === "bookmarks (/Outlines)"),
    ).toBe(true);
    expect(warmRs.scrubbedAltCount).toBe(warmTs.scrubbedAltCount);

    const tTs0 = performance.now();
    const tsOut = scrubAndVerifyPostRedaction(pdf, req);
    const tsMs = performance.now() - tTs0;
    const tRs0 = performance.now();
    const rsOut = scrubAndVerifyPostRedaction(pdf, req, core);
    const rsMs = performance.now() - tRs0;
    console.info(
      `[bench #3968] 50p tagged+bookmarked post-redact: Rust WASM=${rsMs.toFixed(1)}ms vs TS=${tsMs.toFixed(1)}ms (ratio=${(tsMs / Math.max(0.1, rsMs)).toFixed(2)}x)`,
    );
    expect(rsOut.integrity?.bodyLeakedTerms).toEqual([]);
    expect(rsOut.integrity?.nonBodyLeaks).toEqual(tsOut.integrity?.nonBodyLeaks);
    const rsRaw = decodeRawLatin1(rsOut.bytes);
    expect(rsRaw).not.toContain("/Metadata");
    expect(rsRaw).not.toContain("secret@example.com");
    expect(rsRaw).toContain("https://keep.example.org/p49");
    expect(rsRaw).toContain(encodePdfUnicodeString("홍길동과 이산 섹션 49").slice(1, -1));

    if (hasSwiftPdfKit()) {
      const dir = mkdtempSync(join(tmpdir(), "vellum-3968-"));
      const path = join(dir, "out50.pdf");
      writeFileSync(path, rsOut.bytes);
      try {
        const count = execFileSync(
          "swift",
          [
            "-e",
            `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${path}"))!; print(doc.pageCount)`,
          ],
          { encoding: "utf8" },
        ).trim();
        expect(count).toBe("50");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
