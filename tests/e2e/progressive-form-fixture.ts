import type { Page } from "@playwright/test";
import type { FormFieldDraft } from "../../packages/core/src/index.js";

const chunkSize = 4096;
export const formDraft = {
  id: "project-owner",
  type: "text",
  name: "ProjectOwner",
  pageIndex: 1,
  rect: { left: 0.1, top: 0.325, width: 0.8, height: 0.055 },
  defaultValue: "Vellum",
} satisfies FormFieldDraft;

export const pageTitles = ["Opening summary", "Contact information", "Submission receipt"];

function pageStream(index: number) {
  const labels = ["Review all three pages.", "Project owner", "Keep this copy for your records."];
  const content = [
    "0.93 0.96 0.99 rg 0 680 600 120 re f",
    "0.05 0.4 0.4 rg 60 708 32 4 re f",
    `BT /F1 13 Tf 60 733 Td (VELLUM    /    PROJECT RECORD    /    0${index + 1}) Tj ET`,
    "0.06 0.15 0.24 rg",
    `BT /F1 28 Tf 60 620 Td (${pageTitles[index]}) Tj ET`,
    `BT /F1 16 Tf 60 561 Td (${labels[index]}) Tj ET`,
    ...(index === formDraft.pageIndex ? ["0.4 0.6 0.7 RG 59 495 482 46 re S"] : []),
  ].join("\n");
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

/** The page tree and first page are in the initial chunk. Other streams are in separate ranges. */
export function buildProgressiveFormPdf(): Buffer {
  let data = "%PDF-1.4\n";
  const offsets: number[] = [];
  function add(body: string) {
    offsets.push(data.length);
    data += `${offsets.length} 0 obj\n${body}\nendobj\n`;
  }
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [4 0 R 5 0 R 6 0 R] /Count 3 >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pageTitles.length; i++) {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${7 + i} 0 R >>`,
    );
  }
  for (let i = 0; i < pageTitles.length; i++) {
    data = data.padEnd(i * 2 * chunkSize, "\n");
    add(pageStream(i));
  }
  data = data.padEnd(6 * chunkSize, "\n");
  const xref = data.length;
  data += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) data += `${String(offset).padStart(10, "0")} 00000 n \n`;
  data += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(data, "ascii");
}

export async function routeProgressiveFormPdf(page: Page) {
  const url = new URL("/progressive-form.pdf", page.url()).href;
  const pdf = buildProgressiveFormPdf();
  const ranges: number[] = [];
  const headers = {
    "accept-ranges": "bytes",
    "content-type": "application/pdf",
    etag: '"vellum-progressive-form-1"',
  };
  let fail = false;
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() === "HEAD") {
      return route.fulfill({ headers: { ...headers, "content-length": String(pdf.length) } });
    }
    const range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return route.fulfill({ headers, body: pdf });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), pdf.length - 1);
    ranges.push(start);
    if (fail) {
      fail = false;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${pdf.length}` },
      body: pdf.subarray(start, end + 1),
    });
  });
  return {
    url,
    chunkSize,
    ranges,
    failNextRange() {
      fail = true;
    },
  };
}
