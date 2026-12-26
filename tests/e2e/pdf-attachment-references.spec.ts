import path from "node:path";
import { expect, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const workerUrl = `/@fs/${path.resolve("tests/e2e/pdf-attachment-worker.ts").replaceAll(path.sep, "/")}`;

interface Example {
  title: string;
  payload: "ABC" | "ABCendstreamXYZ";
  indirectLength?: boolean;
  indirectDictionary?: boolean;
  indirectName?: boolean;
}

const examples: Example[] = [
  { title: "direct /Length 15", payload: "ABCendstreamXYZ" },
  { title: "indirect /Length 9 0 R", payload: "ABCendstreamXYZ", indirectLength: true },
  { title: "direct /F and /EF", payload: "ABC" },
  { title: "indirect /EF 7 0 R", payload: "ABC", indirectDictionary: true },
  { title: "indirect file name /F 8 0 R", payload: "ABC", indirectName: true },
  {
    title: "indirect file name, dictionary and length together",
    payload: "ABCendstreamXYZ",
    indirectName: true,
    indirectDictionary: true,
    indirectLength: true,
  },
];

function samplePdf({ payload, indirectLength, indirectDictionary, indirectName }: Example) {
  const name = "(x.txt)";
  const files = "<< /F 6 0 R >>";
  const length = String(payload.length);
  // Use null for unused objects to keep resource numbers fixed across samples.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(x.txt) 4 0 R] >> >> >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>",
    `<< /Type /Filespec /F ${indirectName ? "8 0 R" : name} /EF ${indirectDictionary ? "7 0 R" : files} >>`,
    "<< /Length 3 >>\nstream\nq Q\nendstream",
    `<< /Type /EmbeddedFile /Length ${indirectLength ? "9 0 R" : length} >>\nstream\n${payload}\nendstream`,
    indirectDictionary ? files : "null",
    indirectName ? name : "null",
    indirectLength ? length : "null",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Root 1 0 R /Size ${size} >>\nstartxref\n${xref}\n%%EOF\n`;
}

type Reference = {
  count: number;
  attachments: { fileName: string; size: number; data: Uint8Array }[];
};

test("attachment metadata and extracted bytes match PDFium for direct and indirect entries (#1131, #1133)", async ({
  page,
}) => {
  await page.goto("/");
  const session = await page.evaluateHandle(
    async ({ apiUrl, workerUrl }) => {
      const {
        listPdfAttachments,
        extractPdfAttachments,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const worker = new Worker(workerUrl, { type: "module" });
      const wasm = new URL("/vellum-assets/wasm", location.href).href;
      const inspect = async (source: string) => {
        const bytes = new TextEncoder().encode(source);
        const reference = await new Promise<Reference>((resolve, reject) => {
          worker.onmessage = ({ data }: MessageEvent<Reference | { error: string }>) => {
            if ("error" in data) reject(new Error(data.error));
            else resolve(data);
          };
          worker.onerror = (event) => reject(new Error(event.message));
          worker.postMessage({ wasm, bytes });
        });
        const listed = listPdfAttachments(bytes);
        const extracted = await extractPdfAttachments(bytes);
        return {
          count: reference.count,
          files: reference.attachments.map(({ data, ...meta }) => ({
            ...meta,
            data: Array.from(data),
          })),
          listed,
          extracted: extracted.map(({ data, ...meta }) => ({ ...meta, data: Array.from(data) })),
        };
      };
      return { worker, inspect };
    },
    { apiUrl, workerUrl },
  );
  try {
    for (const example of examples) {
      await test.step(example.title, async () => {
        const result = await session.evaluate(
          ({ inspect }, source) => inspect(source),
          samplePdf(example),
        );
        const data = Array.from(new TextEncoder().encode(example.payload));
        expect(result.count).toBe(1);
        expect(result.files).toEqual([{ fileName: "x.txt", size: data.length, data }]);
        const [file] = result.files;
        expect(result.listed).toEqual([
          expect.objectContaining({
            fileName: file.fileName,
            compressedSize: file.size,
            compressed: false,
          }),
        ]);
        expect(result.extracted).toEqual([
          expect.objectContaining({ ...file, id: result.listed[0].id, compressed: false }),
        ]);
        expect(result.extracted[0].skippedReason).toBeUndefined();
      });
    }
  } finally {
    await session.evaluate(({ worker }) => worker.terminate());
    await session.dispose();
  }
});
