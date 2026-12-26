import path from "node:path";
import { expect, test } from "@playwright/test";
import { objectStreamPdf } from "./pdf-metadata-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const pages = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
const sheet = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>";
const template =
  '<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform/></template>';
const datasets =
  '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><edition>2</edition></xfa:data></xfa:datasets>';

function stream(body: string) {
  return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function xfaPdf(count: number) {
  const packets = ["(template) 5 0 R", ...Array(count - 1).fill("(datasets) 6 0 R")];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
    pages,
    sheet,
    `<< /Fields [] /XFA [${packets.join(" ")}] >>`,
    stream(template),
    stream(datasets),
  ];
  let pdf = "%PDF-1.7\n";
  const size = objects.length + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const [i, body] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return `${pdf}${xref}trailer\n<< /Root 1 0 R /Size ${size} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

test("one compressed object stream exposes its layer and file specification (#1324)", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(
    async ({ apiUrl, source }) => {
      const {
        extractPdfLayers,
        listPdfAttachments,
        extractPdfAttachments,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const bytes = new Uint8Array(source);
      const layers = extractPdfLayers(bytes);
      const listed = listPdfAttachments(bytes);
      const extracted = await extractPdfAttachments(bytes);
      return {
        layers: layers.map(({ name, visible }) => ({ name, visible })),
        listed: listed.map(({ fileName }) => fileName),
        extracted: extracted.map(({ fileName, data }) => ({ fileName, data: Array.from(data) })),
        unchanged: bytes.every((byte, i) => byte === source[i]),
      };
    },
    { apiUrl, source: Array.from(objectStreamPdf()) },
  );
  expect(result).toEqual({
    layers: [{ name: "Annotations", visible: true }],
    listed: ["notes.txt"],
    extracted: [{ fileName: "notes.txt", data: [65, 66, 67] }],
    unchanged: true,
  });
});

for (const count of [3, 256]) {
  test(`XFA returns each distinct packet once from ${count} references (#1324)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, source }) => {
        const {
          extractXfaXmlFromPdf,
          extractAllXfaXmlFromPdf,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const bytes = new TextEncoder().encode(source);
        return {
          all: extractAllXfaXmlFromPdf(bytes),
          data: extractXfaXmlFromPdf(bytes),
          unchanged: new TextDecoder().decode(bytes) === source,
        };
      },
      { apiUrl, source: xfaPdf(count) },
    );
    expect(result).toEqual({ all: `${template}\n${datasets}`, data: datasets, unchanged: true });
  });
}

test("both XFA readers reject 257 references before deduplication (#1324)", async ({ page }) => {
  await page.goto("/");
  const { errors, messages } = await page.evaluate(
    async ({ apiUrl, source }) => {
      const {
        extractXfaXmlFromPdf,
        extractAllXfaXmlFromPdf,
        VellumError,
        formatErrorMessage,
        getMessages,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const errors = [extractAllXfaXmlFromPdf, extractXfaXmlFromPdf].map((read) => {
        const bytes = new TextEncoder().encode(source);
        try {
          read(bytes);
          return null;
        } catch (error) {
          if (!(error instanceof VellumError)) throw error;
          return {
            code: error.code,
            ko: formatErrorMessage(error.code, "ko"),
            en: formatErrorMessage(error.code, "en"),
            unchanged: new TextDecoder().decode(bytes) === source,
          };
        }
      });
      const messages = {
        ko: getMessages("ko").errors.PDF_DATA_LIMIT_EXCEEDED,
        en: getMessages("en").errors.PDF_DATA_LIMIT_EXCEEDED,
      };
      return { errors, messages };
    },
    { apiUrl, source: xfaPdf(257) },
  );
  expect(messages.ko).toMatch(/[가-힣]/);
  expect(messages.en).toMatch(/[A-Za-z]/);
  expect(messages.en).not.toEqual(messages.ko);
  for (const error of errors) {
    expect(error).toEqual({ code: "PDF_DATA_LIMIT_EXCEEDED", ...messages, unchanged: true });
  }
});
