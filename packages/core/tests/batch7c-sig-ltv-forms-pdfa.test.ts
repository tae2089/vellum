import { describe, expect, it } from "vitest";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";
import { appendPadesLtvDssIncrement } from "../src/signature-ltv.js";
import { scrubRedactedFieldValues } from "../src/worker/pdfium-redaction-scrub.js";

function buildPdf(objs: string[], trailerExtra = ""): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

describe("Batch 7c regressions (#466, #468, #469, #470, #472, #473, #474, #475)", () => {
  it("#466 rejects /ObjStm PDFs where catalog/page is inaccessible in LTV, forms, and signing", async () => {
    const objStmPdf = buildPdf([
      "2 0 obj\n<< /Type /ObjStm /N 1 /First 5 >>\nstream\n1 0 \nendstream\nendobj\n",
    ]);
    expect(() =>
      appendPadesLtvDssIncrement(objStmPdf, { certs: [], ocsps: [], crls: [] }),
    ).toThrowError(/ObjStm/);
    expect(() =>
      appendAcroFormFieldsToPdf(
        objStmPdf,
        [
          {
            id: "f1",
            name: "a",
            type: "text",
            pageIndex: 0,
            rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
          },
        ],
        [{ width: 600, height: 800 }],
      ),
    ).toThrowError(/ObjStm/);
    await expect(
      signPdfBytes(objStmPdf, {
        externalSigner: () => new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]),
      }),
    ).rejects.toThrowError(/ObjStm/);
  });

  it("#468 scrubs Korean UTF-16BE literal field names and array/indirect /V, /DV, /RV entries", () => {
    // UTF-16BE BOM literal for "번호": \xFE\xFF\xBC\x88\xD6\x38
    const korName = "\xFE\xFF\xBC\x88\xD6\x38";
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n",
      "3 0 obj\n<< /Fields [4 0 R 5 0 R] >>\nendobj\n",
      `4 0 obj\n<< /T (${korName}) /V [(A) (B)] /DV (secret) /RV (nested (ok) val) >>\nendobj\n`,
      "5 0 obj\n<< /T (ssn) /V 6 0 R /DV [(x)] >>\nendobj\n",
      "6 0 obj\n(999-99-9999)\nendobj\n",
    ]);
    const scrubbed = decodeRawLatin1(scrubRedactedFieldValues(pdf, new Set(["번호", "ssn"])));
    expect(scrubbed).not.toContain("secret");
    expect(scrubbed).not.toContain("[(A) (B)]");
    expect(scrubbed).not.toContain("/RV");
    expect(scrubbed).not.toContain("/V 6 0 R");
    expect(scrubbed).not.toContain("/DV [(x)]");
  });

  it("#469 writes valid full-file /ByteRange for /DocTimeStamp in appendPadesLtvDssIncrement", async () => {
    const base = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const fakeDer = new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]);
    const ltv = appendPadesLtvDssIncrement(base, {
      certs: [fakeDer],
      ocsps: [],
      crls: [],
      timestampTokenDer: fakeDer,
    });
    const text = decodeRawLatin1(ltv);
    const brMatch = /\/DocTimeStamp true \/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/.exec(text);
    expect(brMatch).not.toBeNull();
    const [, a = -1, b = -1, c = -1, d = -1] = (brMatch ?? []).map((x) => Number.parseInt(x, 10));
    expect(a).toBe(0);
    expect(c + d).toBe(ltv.byteLength);
    expect(text[b]).toBe("<");
    expect(text[c - 1]).toBe(">");
  });

  it("#470 encodes Korean form field name, default value, and select options as UTF-16BE hex", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const out = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "k1",
          name: "이름",
          defaultValue: "홍길동",
          options: ["서울", "부산"],
          type: "select",
          pageIndex: 0,
          rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const text = decodeRawLatin1(out);
    expect(text).toContain("/T <FEFFC774B984>");
    expect(text).toContain("/V <FEFFD64DAE38B3D9>");
    expect(text).toContain("/Opt [<FEFFC11CC6B8> <FEFFBD80C0B0>]");
  });

  it("#472, #473, #474 preserve indirect /Annots, Kids page order, unique field names, nested /AcroForm /DR, inherited MediaBox, and raw bytes", async () => {
    const rawPageLabel = "\xFE\xFF\xAC\x00";
    const pdf = buildPdf([
      `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /PageLabels (${rawPageLabel}) /AcroForm << /DR << /Font << /F0 7 0 R >> >> /Fields [8 0 R] >> >>\nendobj\n`,
      "2 0 obj\n<< /Type /Pages /MediaBox [50 100 650 900] /Kids [5 0 R 3 0 R] /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Annots 6 0 R >>\nendobj\n",
      "4 0 obj\n<< /Length 4 >>\nstream\nq Q\nendstream\nendobj\n",
      "5 0 obj\n<< /Type /Page /Parent 2 0 R /Annots 6 0 R >>\nendobj\n",
      "6 0 obj\n[8 0 R]\nendobj\n",
      "7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
      "8 0 obj\n<< /Type /Annot /Subtype /Widget /T (Signature1) >>\nendobj\n",
    ]);

    const signed = await signPdfBytes(pdf, {
      pageIndex: 0,
      externalSigner: () => new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]),
    });
    expect(signed.fieldName).toBe("Signature2");
    const signedText = decodeRawLatin1(signed.bytes);
    expect(signedText).toContain(`/P 5 0 R`);
    expect(signedText).toMatch(
      new RegExp(`6 0 obj\\s+\\[8 0 R ${signed.widgetObjectNumber} 0 R\\s*\\]\\s+endobj`),
    );
    expect(signedText).toContain(`/Fields [8 0 R ${signed.widgetObjectNumber} 0 R]`);
    expect(signedText).toContain(`/PageLabels (${rawPageLabel})`);
    expect(signedText).not.toContain("/Font << /F0 7 0 R >> /Fields");

    const withForm = appendAcroFormFieldsToPdf(
      pdf,
      [
        {
          id: "f",
          name: "box",
          type: "text",
          pageIndex: 0,
          rect: { left: 0, top: 0, width: 0.5, height: 0.25 },
        },
      ],
      [{ width: 600, height: 800 }],
    );
    const formText = decodeRawLatin1(withForm);
    // Inherited MediaBox origin (50, 100): left=50, right=350, bottom=700, top=900
    expect(formText).toContain("/Rect [50 700 350 900]");
    expect(formText).toContain("/NeedAppearances true");
  });

  it("#475 preserves source /Title, /Author, and /Lang and omits /Marked true on untagged PDFs", () => {
    const pdf = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Lang (ko-KR) >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
        "4 0 obj\n<< /Title (My Contract) /Author (Kim) >>\nendobj\n",
      ],
      " /Info 4 0 R",
    );
    const res = convertToPdfA2b(pdf);
    const out = decodeRawLatin1(res.bytes);
    expect(res.language).toBe("ko-KR");
    expect(out).toContain("/Lang (ko-KR)");
    expect(out).toContain("My Contract");
    expect(out).toContain("<dc:creator><rdf:Seq><rdf:li>Kim</rdf:li></rdf:Seq></dc:creator>");
    expect(out).not.toContain("/MarkInfo << /Marked true >>");
  });
});
