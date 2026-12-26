import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as sdk from "../packages/core/dist/index.js";
import { buildLatinTestFont } from "../tests/e2e/korean-font-fixture.ts";

const input = new Uint8Array(
  readFileSync(new URL("../tests/fixtures/rewrite-streams.pdf", import.meta.url)),
);
const options = { language: "en-US" };
const outputs = {
  original: input,
  optimizePdfBytes: sdk.optimizePdfBytes(input.slice()).bytes,
  optimizePdfBytesAsync: (await sdk.optimizePdfBytesAsync(input.slice(), { downsampleDpi: 144 }))
    .bytes,
  convertToPdfA2b: sdk.convertToPdfA2b(input.slice(), options).bytes,
  convertToPdfA3b: sdk.convertToPdfA3b(input.slice(), options).bytes,
  convertToPdfA3bWithAttachment: sdk.convertToPdfA3b(input.slice(), {
    ...options,
    attachments: [
      { fileName: "note.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("Review") },
    ],
  }).bytes,
  flattenPdfTransparency: sdk.flattenPdfTransparency(input.slice()).bytes,
  convertPdfColorSpace: sdk.convertPdfColorSpace(input.slice(), "grayscale").bytes,
  tagPdfForPdfUa: sdk.tagPdfForPdfUa(input.slice(), { title: "Project review", lang: "en-US" }),
  embedUnembeddedFonts: sdk.embedUnembeddedFonts(input.slice(), buildLatinTestFont()).bytes,
};

const result = spawnSync("python", ["scripts/check_pdf_rewrites.py"], {
  input: JSON.stringify(outputs, (_key, value) =>
    value instanceof Uint8Array ? Buffer.from(value).toString("base64") : value,
  ),
  stdio: ["pipe", "inherit", "inherit"],
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
