import path from "node:path";
import type { Page } from "@playwright/test";
import type { VellumAttachmentPanelElement } from "../../packages/ui/src/components/attachment-panel.js";
import { loadDemoComponents } from "./load-demo-components";
import { buildVersionPdf } from "./range-version-fixture";

const longBase = "a".repeat(121);
const names = [
  "short.pdf",
  `${longBase}.pdf`,
  `${longBase}.csv`,
  "  T\u202eea\u0000m  Notes\u2066.Pd\u2069F  ",
];

export async function mountDownloadNames(page: Page, fileNames = names) {
  await loadDemoComponents(page, "vellum-attachment-panel");
  const observed = await page.evaluateHandle((fileNames) => {
    const panel = document.createElement("vellum-attachment-panel") as VellumAttachmentPanelElement;
    panel.style.width = "360px";
    panel.style.height = "320px";
    panel.attachments = fileNames.map((fileName, i) => {
      const data = new TextEncoder().encode(`Sample ${i}`);
      return {
        id: `sample-${i}`,
        fileName,
        mimeType: "application/octet-stream",
        description: "",
        size: data.length,
        data,
        compressed: false,
      };
    });
    const downloads: string[] = [];
    // Observe the actual anchor after the component's cancelable attachment event.
    // Block the browser's default file save, including links with an empty name.
    document.addEventListener(
      "click",
      (event) => {
        const link = event.target;
        if (!(link instanceof HTMLAnchorElement) || !link.href.startsWith("blob:")) return;
        event.preventDefault();
        downloads.push(link.download);
      },
      true,
    );
    document.body.replaceChildren(panel);
    return downloads;
  }, fileNames);
  return {
    panel: page.locator("vellum-attachment-panel"),
    downloads: () => observed.jsonValue(),
  };
}

const dispositions = [
  "attachment; filename=My Report.pdf;foo=bar",
  String.raw`attachment; filename="a;b \"quote\".pdf";foo=bar`,
  `attachment; filename="fallback.pdf"; filename*=UTF-8''${encodeURIComponent("보고서 1.pdf")}`,
  "attachment; filename=safe.pdf; filename*=UTF-8''%FF.pdf",
  "attachment; filename*=UTF-8''%FF.pdf; filename=safe.pdf",
];

export async function probeDispositionNames(page: Page, ranged = false) {
  const pdf = buildVersionPdf("B");
  const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
  const results = [];
  for (const [index, header] of dispositions.entries()) {
    const url = new URL(`/download-${index}.pdf`, page.url()).href;
    const requests: string[] = [];
    await page.route(url, (route) => {
      const request = route.request();
      const headers = {
        "content-type": "application/pdf",
        "content-disposition": header,
        "accept-ranges": "bytes",
        etag: '"sample-1"',
      };
      if (request.method() === "HEAD") {
        requests.push("HEAD");
        return route.fulfill({
          headers: {
            "content-length": String(pdf.length),
            "accept-ranges": "bytes",
            etag: headers.etag,
          },
        });
      }
      const match = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
      if (!match) {
        requests.push("GET");
        return route.fulfill({ headers, body: pdf });
      }
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), pdf.length - 1);
      requests.push("206");
      return route.fulfill({
        status: 206,
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${pdf.length}` },
        body: pdf.subarray(start, end + 1),
      });
    });
    const fileName = await page.evaluate(
      async ({ api, url, ranged }) => {
        const { resolveDocumentSource }: typeof import("../../packages/core/src/index.js") =
          await import(api);
        const source = await resolveDocumentSource(url, {
          enableRangeStreaming: ranged,
          rangeChunkSize: 4096,
        });
        return source.fileName;
      },
      { api: `/@fs/${core}`, url, ranged },
    );
    results.push({ header, fileName, requests });
  }
  return results;
}
