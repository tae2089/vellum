import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { Page } from "@playwright/test";

const headers = {
  "accept-ranges": "bytes",
  "content-type": "application/pdf",
  etag: '"vellum-large-1"',
  "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT",
};
const titles = ["Project overview", "Review notes", "Final approval"];

function pageStream(index: number) {
  const last = index === titles.length - 1;
  const content = [
    "0.94 0.96 0.98 rg 0 394 600 106 re f",
    "0.04 0.36 0.34 rg 56 420 30 4 re f",
    `BT /F1 13 Tf 56 444 Td (VELLUM    /    PROJECT RECORD    /    0${index + 1}) Tj ET`,
    "0.08 0.14 0.22 rg",
    `BT /F1 34 Tf 56 323 Td (${titles[index]}) Tj ET`,
    last ? "0.04 0.48 0.40 rg" : "0.18 0.29 0.52 rg",
    "56 86 488 128 re f",
    "1 1 1 rg",
    `BT /F1 21 Tf 82 144 Td (${last ? "Review complete" : "Review in progress"}) Tj ET`,
  ].join("\n");
  // Put the actual drawing and text at the end of the oversized content stream.
  const padding = last ? " ".repeat(9 * 1024 * 1024) : "";
  return `<< /Length ${padding.length + content.length} >>\nstream\n${padding}${content}\nendstream`;
}

/** The 9 MiB stream exceeds Vellum's default range cache of 32 × 256 KiB. */
export function buildLargeProgressivePdf(): Buffer {
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  function add(body: string) {
    offsets.push(pdf.length);
    pdf += `${offsets.length} 0 obj\n${body}\nendobj\n`;
  }
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [4 0 R 5 0 R 6 0 R] /Count 3 >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < titles.length; i++) {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 500] /Resources << /Font << /F1 3 0 R >> >> /Contents ${7 + i} 0 R >>`,
    );
  }
  add(pageStream(0));
  add(pageStream(1));
  pdf = pdf.padEnd(256 * 1024, "\n");
  add(pageStream(2));
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

export async function routeLargeProgressivePdf(page: Page, linearized = false) {
  const pdf = linearized
    ? gunzipSync(readFileSync("tests/fixtures/large-linearized.pdf.gz"))
    : buildLargeProgressivePdf();
  const source = {
    url: new URL("/large-progressive.pdf", page.url()).href,
    totalBytes: pdf.length,
    ranges: [] as number[],
    fullGets: 0,
    failAt: -1,
    failedRanges: 0,
  };
  await page.route(source.url, async (route) => {
    const request = route.request();
    if (request.method() === "HEAD") {
      return route.fulfill({ headers: { ...headers, "content-length": String(pdf.length) } });
    }
    const range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) {
      source.fullGets++;
      return route.fulfill({ headers, body: pdf });
    }
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), pdf.length - 1);
    if (start === source.failAt) {
      source.failedRanges++;
      return route.fulfill({ status: 503 });
    }
    source.ranges.push(start);
    return route.fulfill({
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${pdf.length}` },
      body: pdf.subarray(start, end + 1),
    });
  });
  return source;
}
