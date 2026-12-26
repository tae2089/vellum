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
  optimizePdfBytes: sdk.optimizePdfBytes(input).bytes,
  optimizePdfBytesAsync: (await sdk.optimizePdfBytesAsync(input, { downsampleDpi: 144 })).bytes,
  convertToPdfA2b: sdk.convertToPdfA2b(input, options).bytes,
  convertToPdfA3b: sdk.convertToPdfA3b(input, options).bytes,
  flattenPdfTransparency: sdk.flattenPdfTransparency(input).bytes,
  convertPdfColorSpace: sdk.convertPdfColorSpace(input, "grayscale").bytes,
  tagPdfForPdfUa: sdk.tagPdfForPdfUa(input, { title: "Project review", lang: "en-US" }),
  embedUnembeddedFonts: sdk.embedUnembeddedFonts(input, buildLatinTestFont()).bytes,
};

const result = spawnSync("python", ["scripts/check_pdf_rewrites.py"], {
  input: JSON.stringify(outputs, (_key, value) =>
    value instanceof Uint8Array ? Buffer.from(value).toString("base64") : value,
  ),
  stdio: ["pipe", "inherit", "inherit"],
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
