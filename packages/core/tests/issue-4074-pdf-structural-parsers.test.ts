import { describe, expect, it } from "vitest";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { findCatalogObjNumAcrossXref, parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { linkReplyAnnotationsDetailed } from "../src/worker/pdfium-annot-metadata.js";
import { pdfBytesUseType3Font } from "../src/worker/pdfium-content-edit.js";
import { repairFormXObjectContents } from "../src/worker/pdfium-redaction-form-repair.js";
import {
  scrubMarkedContentStream,
  stripAltKeysIfMatching,
} from "../src/worker/pdfium-redaction-side-helpers.js";
import { readUserUnits } from "../src/worker/pdfium-user-unit.js";
import { countConvertedFieldsInPdf } from "../src/xfa-convert-summary.js";
import { detectXfaInPdf } from "../src/xfa-parser.js";
import { extractXfaXmlFromPdf } from "../src/xfa-writer.js";

function buildClassicPdf(
  objects: ReadonlyArray<{ id: number; gen?: number; body: Uint8Array | string }>,
  rootRef: string,
  infoRef?: string,
): Uint8Array {
  const header = encodeRawLatin1("%PDF-1.5\n");
  const chunks: Uint8Array[] = [header];
  const entries = new Map<number, { off: number; gen: number }>();
  let cursor = header.byteLength;
  let maxId = 0;
  for (const obj of objects) {
    const gen = obj.gen ?? 0;
    const body = typeof obj.body === "string" ? encodeRawLatin1(obj.body) : obj.body;
    entries.set(obj.id, { off: cursor, gen });
    maxId = Math.max(maxId, obj.id);
    const head = encodeRawLatin1(`${obj.id} ${gen} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
  }
  const xrefOff = cursor;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    const e = entries.get(i);
    xref += e
      ? `${String(e.off).padStart(10, "0")} ${String(e.gen).padStart(5, "0")} n \n`
      : "0000000000 65535 f \n";
  }
  const infoPart = infoRef ? ` /Info ${infoRef}` : "";
  xref += `trailer\n<< /Size ${maxId + 1} /Root ${rootRef}${infoPart} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

describe("issue #4074: structural TS PDF parsers and helper reuse", () => {
  it("strips #xx escaped and indirect /Alt entries matching redacted tokens", () => {
    const dict = "<< /A#6ct 9 0 R /ActualText (Keep this \\(safe\\)) >>";
    const byObj = new Map([[9, "(Secret \\124oken)"]]); // \124 = 'T'
    const res = stripAltKeysIfMatching(dict, ["Token"], byObj);
    expect(res.removed).toBe(1);
    expect(res.dict).not.toContain("/A#6ct");
    expect(res.dict).toContain("/ActualText");
  });

  it("scrubs marked-content streams with nested parens and replaces /DecodeParms with /FlateDecode", () => {
    const content = "/Span << /Alt (User (Secret) note) >> BDC EMC";
    const compressed = zlibDeflateSync(encodeRawLatin1(content));
    const warnings: string[] = [];
    const res = scrubMarkedContentStream(
      "<< /Filter [/FlateDecode] /DecodeParms << /Predictor 1 /Columns 4 >> >>",
      compressed,
      ["Secret"],
      warnings,
    );
    expect(res.scrubbed).toBe(1);
    expect(res.dict).toContain("/Filter /FlateDecode");
    expect(res.dict).not.toContain("/DecodeParms");
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("links replies using balanced dict end and octal/line-continuation /NM escapes", () => {
    const pdf = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
        { id: 3, body: "<< /Type /Annot /NM (par\\\nent-\\101) >>" },
        { id: 4, body: "<< /Type /Annot /NM (reply-1) /BS << /W 1 >> >>" },
      ],
      "1 0 R",
    );
    const linked = linkReplyAnnotationsDetailed(pdf, [
      {
        id: "parent-A",
        pageIndex: 0,
        kind: { type: "note", text: "p" },
        rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
        color: "#ff0",
      } as never,
      {
        id: "reply-1",
        inReplyTo: "parent-A",
        pageIndex: 0,
        kind: { type: "note", text: "r" },
        rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
        color: "#ff0",
      } as never,
    ]);
    expect(linked.linkedCount).toBe(1);
    expect(linked.unlinkedReplyIds).toEqual([]);
    const text = decodeRawLatin1(linked.bytes);
    expect(text).toContain("/BS << /W 1 >>");
    expect(text).toContain("/IRT 3 0 R /RT /R");
  });

  it("repairs Form XObject contents while stripping nested /DecodeParms and keeping generation numbers", () => {
    const pdf = buildClassicPdf(
      [
        { id: 1, gen: 2, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
        {
          id: 3,
          body: "<< /Type /XObject /Subtype /Form /Contents 4 0 R /Filter /FlateDecode /DecodeParms << /Predictor 1 >> /Length 3 >>\nstream\nabc\nendstream",
        },
        { id: 4, body: "<< /Length 3 >>\nstream\nxyz\nendstream" },
      ],
      "1 2 R",
    );
    const repaired = repairFormXObjectContents(pdf);
    expect(repaired.repairedCount).toBe(1);
    const text = decodeRawLatin1(repaired.bytes);
    expect(text).toContain("1 2 obj");
    expect(text).toContain("00002 n");
    expect(text).not.toContain("/DecodeParms");
    expect(text).not.toContain("/Contents 4 0 R");
    expect(text).toContain("xyz");
  });

  it("detects XFA structurally, reads XFA inside /ObjStm, and counts nested /AcroForm fields", () => {
    const fakePdf = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>" },
        { id: 4, body: "<< /Length 22 >>\nstream\n% /XFA [5 0 R]\n()\nendstream" },
      ],
      "1 0 R",
    );
    expect(detectXfaInPdf(fakePdf)).toBe(false);

    const innerObj = "<< /Type /Catalog /Pages 2 0 R /AcroForm << /XFA [(datasets) 5 0 R] >> >>";
    const objStmRaw = encodeRawLatin1(`1 0\n${innerObj}`);
    const objStmDeflated = zlibDeflateSync(objStmRaw);
    const xfaXml = "<xfa:datasets><xfa:data><name>Kim</name></xfa:data></xfa:datasets>";
    const objStmPdf = buildClassicPdf(
      [
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /UserUnit 2.5 >>" },
        {
          id: 4,
          body: new Uint8Array([
            ...encodeRawLatin1(
              `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStmDeflated.byteLength} >>\nstream\n`,
            ),
            ...objStmDeflated,
            ...encodeRawLatin1("\nendstream"),
          ]),
        },
        { id: 5, body: `<< /Length ${xfaXml.length} >>\nstream\n${xfaXml}\nendstream` },
      ],
      "1 0 R",
    );
    expect(extractXfaXmlFromPdf(objStmPdf)).toContain("<name>Kim</name>");
    expect(readUserUnits(objStmPdf)).toEqual([2.5]);
    expect(findCatalogObjNumAcrossXref(objStmPdf, parseAllPdfObjects(objStmPdf))).toBe(1);

    const formPdf = buildClassicPdf(
      [
        {
          id: 1,
          body: "<< /Type /Catalog /Pages 2 0 R /AcroForm << /DR << /Font << >> >> /Fields [3 0 R 4 0 R 3 0 R] >> >>",
        },
        { id: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
      ],
      "1 0 R",
    );
    expect(countConvertedFieldsInPdf(formPdf)).toBe(2);
  });

  it("ignores /Type3 inside literal strings when checking Type 3 fonts", () => {
    const nonType3 = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /Title (/Subtype /Type3) >>" },
        { id: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
      ],
      "1 0 R",
    );
    expect(pdfBytesUseType3Font(nonType3)).toBe(false);
  });
});
