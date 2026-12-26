import { describe, expect, it } from "vitest";
import { extractPdfAttachments, listPdfAttachments } from "../src/pdf-attachments.js";

const encoder = new TextEncoder();
const streamMarkerText = "ABCendstreamXYZ";
const directSpec = "/F (x.txt) /EF << /F 6 0 R >>";

interface AttachmentFields {
  spec?: string;
  length?: string;
  extra?: string[];
  prefix?: string;
}

/** A one-page PDF with a name tree, a Filespec, and one uncompressed ASCII text file. */
function attachmentPdf(
  payload: string,
  {
    spec = directSpec,
    length = String(payload.length),
    extra = [],
    prefix = "",
  }: AttachmentFields = {},
): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(x.txt) 4 0 R] >> >> >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>",
    `${prefix}<< /Type /Filespec ${spec}>>`,
    "<< /Length 3 >>\nstream\nq Q\nendstream",
    `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${length} >>\nstream\n${payload}\nendstream`,
    // Optional indirect fields start at object 7. Names use ASCII or UTF-16BE hex.
    ...extra,
  ];
  let pdf = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    xref.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${xref.length}\n${xref.join("")}`;
  pdf += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encoder.encode(pdf);
}

async function expectAttachment(
  pdf: Uint8Array,
  payload: string,
  fileName = "x.txt",
  description = "",
) {
  const data = encoder.encode(payload);
  const info = { id: "att-6", fileName, description, mimeType: "text/plain", compressed: false };
  expect.soft(listPdfAttachments(pdf)).toEqual([{ ...info, compressedSize: data.byteLength }]);
  expect(await extractPdfAttachments(pdf)).toEqual([{ ...info, size: data.byteLength, data }]);
}

describe("PDF attachment stream lengths (#1131)", () => {
  it("reads the full 15-byte payload with a direct length", async () => {
    await expectAttachment(attachmentPdf(streamMarkerText, { length: "15" }), streamMarkerText);
  });

  it("uses the referenced byte count even when the length object follows the stream", async () => {
    const pdf = attachmentPdf(streamMarkerText, { length: "9 0 R", extra: ["null", "null", "15"] });
    await expectAttachment(pdf, streamMarkerText);
  });

  it("preserves lines that contain PDF keywords and the file's trailing CRLF", async () => {
    const payload = "one\nendstream\nendobj\ntwo\r\n";
    const pdf = attachmentPdf(payload, {
      length: "9 0 R",
      extra: ["null", "null", String(encoder.encode(payload).byteLength)],
    });
    await expectAttachment(pdf, payload);
  });

  it("accepts comments around an indirect byte count", async () => {
    const payload = "one\nendstream\nendobj\ntwo\r\n";
    const pdf = attachmentPdf(payload, {
      length: "9 0 R",
      extra: ["null", "null", `% bytes\n${payload.length} % end of value`],
    });
    await expectAttachment(pdf, payload);
  });

  it("counts the complete stream against the extraction limit", async () => {
    const pdf = attachmentPdf(streamMarkerText, { length: "9 0 R", extra: ["null", "null", "15"] });
    expect.soft(listPdfAttachments(pdf)[0]?.compressedSize).toBe(15);
    const files = await extractPdfAttachments(pdf, { maxAttachmentBytes: 14 });
    expect(files).toHaveLength(1);
    expect(files[0]?.data.byteLength).toBe(0);
    expect(files[0]?.skippedReason).toBeTruthy();
  });

  it.each([
    { name: "missing", length: "9 0 R", extra: [] },
    { name: "not a number", length: "9 0 R", extra: ["null", "null", "(fifteen)"] },
    { name: "a different generation", length: "9 1 R", extra: ["null", "null", "15"] },
    { name: "too short", length: "9 0 R", extra: ["null", "null", "3"] },
  ])("never offers a truncated file when the length object is $name", async ({ length, extra }) => {
    const pdf = attachmentPdf(streamMarkerText, { length, extra });
    expect.soft(listPdfAttachments(pdf)).toEqual([]);
    expect(await extractPdfAttachments(pdf)).toEqual([]);
  });
});

describe("PDF file specification references (#1133)", () => {
  it("keeps the direct /F and /EF baseline", async () => {
    await expectAttachment(attachmentPdf("ABC"), "ABC");
  });

  it.each([directSpec, "/F (x.txt) /EF 7 0 R"])("allows a comment before %s", async (spec) => {
    const pdf = attachmentPdf("ABC", {
      prefix: "% file specification\n",
      spec,
      extra: ["% file data\n<< /F 6 0 R >>"],
    });
    await expectAttachment(pdf, "ABC");
  });

  it("resolves /EF as a separate dictionary containing the stream reference", async () => {
    const pdf = attachmentPdf("ABC", { spec: "/F (x.txt) /EF 7 0 R", extra: ["<< /F 6 0 R >>"] });
    await expectAttachment(pdf, "ABC");
  });

  it.each(["/F 8 0 R /EF << /F 6 0 R >>", "/EF << /F 6 0 R >> /F 8 0 R"])(
    "distinguishes an indirect /F name from the /F stream in %s",
    async (spec) => {
      const pdf = attachmentPdf("ABC", { spec, extra: ["null", "(x.txt)"] });
      await expectAttachment(pdf, "ABC");
    },
  );

  it("prefers an indirect UTF-16BE /UF and decodes an indirect literal /Desc", async () => {
    const pdf = attachmentPdf("ABC", {
      spec: "/F (x.txt) /UF 7 0 R /Desc 8 0 R /EF << /F 6 0 R >>",
      extra: ["<FEFFAC00002E007400780074>", "(Sample \\(A\\))"],
    });
    await expectAttachment(pdf, "ABC", "가.txt", "Sample (A)");
  });

  it("reads endobj as part of an indirect literal file name", async () => {
    const pdf = attachmentPdf("ABC", {
      spec: "/F 8 0 R /EF << /F 6 0 R >>",
      extra: ["null", "(endobj.txt)"],
    });
    await expectAttachment(pdf, "ABC", "endobj.txt");
  });

  it("keeps the UTF-16BE /UF terminator separate from the adjacent dictionary close", async () => {
    const pdf = attachmentPdf("ABC", {
      spec: "/F (x.txt) /EF << /F 6 0 R >> /UF <FEFFAC00002E007400780074>",
    });
    await expectAttachment(pdf, "ABC", "가.txt");
  });

  it("resolves all three indirect fields together without treating /EF /F as the name", async () => {
    const pdf = attachmentPdf(streamMarkerText, {
      spec: "/EF 7 0 R /F 8 0 R",
      length: "9 0 R",
      extra: ["<< /F 6 0 R >>", "(x.txt)", "15"],
    });
    await expectAttachment(pdf, streamMarkerText);
  });
});
