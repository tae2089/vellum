import type { GcComparison } from "./pdf-gc-worker";

export const pdfGcCases = [
  "duplicate",
  "unique",
  "references",
  "indirect",
  "dictionary",
  "generation",
  "line-ending",
  "mixed",
  "no-root",
] as const;
export type PdfGcCase = (typeof pdfGcCases)[number];

const width = 540;
const height = 360;

function chart(accent: string) {
  return [
    "q 1 g 0 0 540 360 re f",
    "0.10 0.20 0.30 rg 56 288 116 12 re f",
    "0.88 0.92 0.94 rg 186 288 298 12 re f 56 54 428 3 re f",
    "0.10 0.20 0.30 rg 80 74 104 86 re f 356 74 104 178 re f",
    `${accent} rg 218 74 104 138 re f Q`,
  ].join("\n");
}

/** Object 8 is unused. Object 7 is a second copy of stream 6 in some cases. */
export function pdfGcFixture(kind: PdfGcCase): Uint8Array {
  const teal = chart("0.06 0.52 0.53");
  const other = kind === "unique" || kind === "no-root" ? chart("0.84 0.28 0.14") : teal;
  const generation = kind === "generation" ? 1 : 0;
  const page = "/Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Resources << >>";
  // For the indirect case only /Length points to object 5.
  const details =
    kind === "indirect" || kind === "mixed"
      ? "<< >>"
      : kind === "references"
        ? "<< /Notes [(Edition (8 0 R)) /Edition#208] % proof 8 0 R\n /Sizes [<< /Bytes 5 0 R >>] >>"
        : "<< /Bytes 5 0 R >>";
  const piece = `<< /Studio << /LastModified (D:20260101000000Z) /Private ${details} >> >>`;
  function stream(data: string, second = false) {
    const length = kind === "indirect" || (kind === "mixed" && second) ? "5 0 R" : data.length;
    const label = kind === "dictionary" && second ? "Chart  A" : "Chart A";
    return `<< /Length ${length} /Label (${label}) >>\nstream\n${data}\nendstream`;
  }
  // A final CR or LF belongs to the declared payload, before the separate
  // newline that introduces the endstream keyword.
  const first = `${teal}\n`;
  const second = other + (kind === "line-ending" ? "\r" : "\n");
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /PieceInfo ${piece} >>`,
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    `<< ${page} /Contents 6 0 R >>`,
    `<< ${page} /Contents 7 ${generation} R >>`,
    String(first.length),
    stream(first),
    stream(second, true),
    "<< /Title (Previous draft) >>",
    "<< /Title (Quarterly review) >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    const gen = i + 1 === 7 ? generation : 0;
    pdf += `${i + 1} ${gen} obj\n${body}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} ${String(gen).padStart(5, "0")} n \n`;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  const root = kind === "no-root" ? "" : "/Root 1 0 R ";
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<< /Size ${size} ${root}/Info 9 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/** Use one comparison Worker and one production PDFium Worker per browser session. */
export async function createPdfGcSession() {
  const { PdfWorkerClient } = await import("../../packages/core/dist/index.js");
  const client = new PdfWorkerClient();
  const base = new URL("/vellum-assets/wasm", location.href).href;
  let worker: Worker;
  try {
    await client.init(base);
    worker = new Worker(new URL("./pdf-gc-worker.ts", import.meta.url), { type: "module" });
  } catch (error) {
    client.dispose();
    throw error;
  }
  function dispose() {
    worker.terminate();
    client.dispose();
  }

  async function render(source: Uint8Array) {
    const { pages } = await client.open(source, "charts.pdf");
    try {
      if (pages.length !== 2 || pages.some((p) => p.width !== width || p.height !== height)) {
        throw new Error("Unexpected page count or size");
      }
      const images = [];
      for (const { pageIndex } of pages) {
        const rgba = await client.render(pageIndex, width, height, 0);
        const center = ((height / 2) * width + width / 2) * 4;
        if (
          rgba.length !== width * height * 4 ||
          rgba[center + 2] > 200 ||
          rgba[center + 3] !== 255
        ) {
          throw new Error("Expected a filled bar at the center of the chart");
        }
        images.push(rgba);
      }
      return images;
    } finally {
      await client.close();
    }
  }

  // Both Workers have one active document. Await each pair before opening the next.
  async function compare(kind: PdfGcCase) {
    const source = pdfGcFixture(kind);
    const { ts, wasm, optimized } = await new Promise<GcComparison>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<GcComparison | { error: string }>) =>
        "error" in data ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = () => reject(new Error("GC comparison Worker unavailable"));
      worker.postMessage({ source, base });
    });
    if (kind === "no-root") return { ts, wasm, pageMatch: null };
    const before = await render(source);
    const after = await render(optimized);
    const pageMatch = before.every((image, page) =>
      image.every((byte, i) => after[page][i] === byte),
    );
    return { ts, wasm, pageMatch };
  }

  return { compare, dispose };
}
