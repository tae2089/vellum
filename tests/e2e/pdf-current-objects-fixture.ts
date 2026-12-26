import { deflateSync } from "node:zlib";

type Storage = "packed" | "plain";
type XrefRow = [type: number, offsetOrStream: number, generationOrIndex: number];

const pageContent = [
  "0.05 0.23 0.25 rg 0 602 612 190 re f",
  "0.30 0.83 0.72 rg 52 728 38 5 re f",
  "BT /F1 12 Tf 52 697 Td (VELLUM    /    DESIGN REVIEW) Tj ET",
  "1 g",
  "BT /F1 34 Tf 52 638 Td (Project record) Tj ET",
  "0.10 0.18 0.25 rg",
  "BT /F1 20 Tf 52 542 Td (Drawing status) Tj ET",
  "0.92 0.97 0.96 rg 52 428 508 84 re f",
  "0.03 0.43 0.38 rg 52 428 5 84 re f",
  "BT /F1 18 Tf 78 464 Td (Approved for release) Tj ET",
  "/OC /Revision BDC",
  "1 0.78 0.25 rg 52 428 508 84 re f",
  "0.28 0.17 0.08 rg",
  "BT /F1 18 Tf 78 464 Td (Draft for review) Tj ET",
  "EMC",
].join("\n");

function stream(body: string, entries = "") {
  return `<< ${entries} /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function xrefStream(rows: Map<number, XrefRow>, size: number, previous: number) {
  const sorted = [...rows].sort(([a], [b]) => a - b);
  const ranges: number[] = [];
  const bytes = Buffer.alloc(rows.size * 7);
  for (const [index, [id, [type, offset, generation]]] of sorted.entries()) {
    if (index === 0 || sorted[index - 1][0] + 1 !== id) ranges.push(id, 1);
    else ranges[ranges.length - 1]++;
    bytes[index * 7] = type;
    bytes.writeUInt32BE(offset, index * 7 + 1);
    bytes.writeUInt16BE(generation, index * 7 + 5);
  }
  const prev = previous ? ` /Prev ${previous}` : "";
  return stream(
    bytes.toString("latin1"),
    `/Type /XRef /Root 1 0 R /Size ${size} /W [1 4 2] /Index [${ranges.join(" ")}]${prev}`,
  );
}

function metadata(fileId: number, final: boolean): [number, string][] {
  const name = final ? "new.txt" : "old.txt";
  const layer = final ? "Final layer" : "Draft layer";
  const visibility = final ? "/OFF" : "/ON";
  return [
    [5, `<< /Type /OCG /Name (${layer}) >>`],
    [6, `<< /Type /Filespec /F (${name}) /EF << /F ${fileId} 0 R >> >>`],
    [7, `<< /BaseState /ON /Order [5 0 R] ${visibility} [5 0 R] >>`],
    [10, `<< /Names [(${name}) 6 0 R] >>`],
  ];
}

function build(revisions: Storage[]) {
  // Use a byte-preserving encoding for offsets into both the PDF and its streams.
  let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  let next = 11;
  let previous = 0;
  for (const storage of revisions) {
    const rows = new Map<number, XrefRow>();
    const add = (id: number, body: string) => {
      rows.set(id, [1, pdf.length, 0]);
      pdf += `${id} 0 obj\n${body}\nendobj\n`;
    };
    if (!previous) {
      rows.set(0, [0, 0, 65535]);
      add(
        1,
        "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 10 0 R >> /OCProperties << /OCGs [5 0 R] /D 7 0 R >> >>",
      );
      add(2, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
      add(
        3,
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Properties << /Revision 5 0 R >> /Font << /F1 8 0 R >> >> /Contents 9 0 R >>",
      );
      add(8, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
      add(9, stream(pageContent));
    }
    // Each revision has a distinct file stream. A stale Filespec resolves to OLD.
    const fileId = previous ? next++ : 4;
    add(
      fileId,
      stream(previous ? "NEW DATA" : "OLD", "/Type /EmbeddedFile /Subtype /text#2Fplain"),
    );
    const updated = metadata(fileId, previous !== 0);
    if (storage === "plain") {
      for (const [id, body] of updated) add(id, body);
    } else {
      const streamId = next++;
      let header = "";
      let content = "";
      for (const [index, [id, body]] of updated.entries()) {
        rows.set(id, [2, streamId, index]);
        header += `${id} ${content.length} `;
        content += `${body}\n`;
      }
      const packed = deflateSync(header + content).toString("latin1");
      add(
        streamId,
        stream(
          packed,
          `/Type /ObjStm /N ${updated.length} /First ${header.length} /Filter /FlateDecode`,
        ),
      );
    }
    const start = pdf.length;
    const xref = next++;
    rows.set(xref, [1, start, 0]);
    add(xref, xrefStream(rows, next, previous));
    pdf += `startxref\n${start}\n%%EOF\n`;
    previous = start;
  }
  return Buffer.from(pdf, "latin1");
}

export function initialRevisionPdf(first: Storage): Buffer {
  return build([first]);
}

export function revisionPdf(first: Storage, last: Storage): Buffer {
  return build([first, last]);
}
