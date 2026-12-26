import type { Page } from "@playwright/test";

type Edition = "A" | "B";
export type VersionScenario =
  "changed-200" | "changed-date" | "changed-etag" | "strong" | "missing" | "weak";
const chunkSize = 4096;

function pageStream(edition: Edition, index: number) {
  const title = index === 0 ? "Project plan" : "Delivery schedule";
  const color = edition === "A" ? "0.21 0.33 0.59" : "0.01 0.43 0.38";
  const content = [
    "0.94 0.96 0.98 rg 0 338 600 102 re f",
    `${color} rg 54 361 30 4 re f`,
    `BT /F1 13 Tf 54 387 Td (VELLUM    /    PROJECT RECORD    /    0${index + 1}) Tj ET`,
    "0.08 0.14 0.22 rg",
    `BT /F1 32 Tf 54 264 Td (${title}) Tj ET`,
    `${color} rg 54 92 492 112 re f`,
    "1 1 1 rg",
    `BT /F1 28 Tf 82 138 Td (Edition ${edition}) Tj ET`,
  ].join("\n");
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

/** Equal-length editions with the two page streams in different HTTP ranges. */
export function buildVersionPdf(edition: Edition): Buffer {
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  function add(body: string) {
    offsets.push(pdf.length);
    pdf += `${offsets.length} 0 obj\n${body}\nendobj\n`;
  }
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [4 0 R 5 0 R] /Count 2 >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (const id of [6, 7]) {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 440] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id} 0 R >>`,
    );
  }
  add(pageStream(edition, 0));
  pdf = pdf.padEnd(chunkSize, "\n");
  add(pageStream(edition, 1));
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

function versionHeaders(scenario: VersionScenario, edition: Edition) {
  const headers: Record<string, string> = {
    "accept-ranges": "bytes",
    "content-type": "application/pdf",
    date: "Wed, 21 Oct 2015 09:28:00 GMT",
  };
  if (scenario === "missing") return headers;
  if (scenario === "weak") return { ...headers, etag: `W/"edition-${edition}"` };
  headers["last-modified"] =
    edition === "A" || scenario === "changed-etag"
      ? "Wed, 21 Oct 2015 07:28:00 GMT"
      : "Wed, 21 Oct 2015 08:28:00 GMT";
  if (scenario !== "changed-date") headers.etag = `"edition-${edition}"`;
  return headers;
}

export async function routeVersionPdf(page: Page, scenario: VersionScenario) {
  const initialPdf = buildVersionPdf("A");
  const latestPdf = buildVersionPdf("B");
  const url = new URL(`/range-version-${scenario}.pdf`, page.url()).href;
  const requests: {
    method: string;
    range: string | null;
    ifRange: string | null;
    status: number;
    version: Edition;
  }[] = [];
  let version: Edition = "A";
  await page.route(url, async (route) => {
    const request = route.request();
    const method = request.method();
    const range = request.headers().range ?? null;
    const ifRange = request.headers()["if-range"] ?? null;
    const match = range?.match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(match?.[1]);
    if (method === "GET" && (!match || start > 0) && scenario !== "strong") version = "B";
    const pdf = version === "A" ? initialPdf : latestPdf;
    const headers = versionHeaders(scenario, version);
    const status = match && !(version === "B" && scenario === "changed-200") ? 206 : 200;
    requests.push({ method, range, ifRange, status, version });
    if (method === "HEAD") {
      return route.fulfill({
        status,
        headers: { ...headers, "content-length": String(pdf.length) },
      });
    }
    if (!match || status === 200) return route.fulfill({ status, headers, body: pdf });
    const end = Math.min(Number(match[2]), pdf.length - 1);
    headers["content-range"] = `bytes ${start}-${end}/${pdf.length}`;
    return route.fulfill({ status, headers, body: pdf.subarray(start, end + 1) });
  });
  return { url, requests, chunkSize };
}
