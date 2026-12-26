import path from "node:path";
import type { Page } from "@playwright/test";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");

function buildPdf(titles: string[]) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${titles.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${titles.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, title] of titles.entries()) {
    const content = [
      "0.93 0.96 0.98 rg 0 344 600 96 re f",
      "0.05 0.38 0.37 rg 54 370 30 4 re f",
      `BT /F1 13 Tf 54 394 Td (VELLUM    /    PROJECT REVIEW    /    0${index + 1}) Tj ET`,
      "0.09 0.15 0.23 rg",
      `BT /F1 30 Tf 54 282 Td (${title}) Tj ET`,
      "0.68 0.74 0.8 RG 54 124 m 546 124 l S",
      "0.3 0.36 0.43 rg",
      "BT /F1 12 Tf 54 94 Td (Project record) Tj ET",
    ].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 440] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((obj, i) => {
    const start = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

// Pause one real bitmap decode. Keep test messages separate from the PDF Worker protocol.
async function pauseImageDecode(page: Page, channel: string) {
  await page.route(
    /\/pdf-worker\.js(?:\?|$)/,
    async (route) => {
      const response = await route.fetch();
      const gate = `
        {
          const port = new BroadcastChannel(${JSON.stringify(channel)});
          port.onmessage = () => {
            if (!self.createImageBitmap || !self.OffscreenCanvas) {
              port.postMessage("unsupported");
              return;
            }
            const decode = self.createImageBitmap.bind(self);
            let release;
            const held = new Promise(resolve => { release = resolve; });
            self.createImageBitmap = async (...args) => {
              self.createImageBitmap = decode;
              port.postMessage("paused");
              await held;
              return decode(...args);
            };
            port.onmessage = () => { release(); port.close(); };
            port.postMessage("armed");
          };
        }
      `;
      await route.fulfill({ response, body: (await response.text()) + gate });
    },
    { times: 1 },
  );
}

export async function openPdfSaveFixture(page: Page) {
  const channel = crypto.randomUUID();
  await pauseImageDecode(page, channel);
  const session = await page.evaluateHandle(
    async ({ channel, url, original, replacement }) => {
      const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
        url
      );
      const client = new PdfWorkerClient();
      const port = new BroadcastChannel(channel);
      const encode = (pdf: string) => new TextEncoder().encode(pdf);
      await client.init(new URL("/vellum-assets/wasm", location.href).href);
      let pageCount = (await client.open(encode(original), "project-review.pdf")).pageCount;

      function drawMark(type: "signature" | "stamp") {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 176;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas not available");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.lineWidth = 8;
        if (type === "signature") {
          ctx.strokeStyle = "#154cdc";
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          const path = new Path2D(
            "M20 95 Q88 -20 66 137 Q116 22 151 20 C171 17 93 140 153 98 Q225 42 175 100 Q174 138 242 70 C320 -40 246 110 233 115 Q274 81 292 72 Q293 125 340 86 Q363 75 361 100 Q389 88 457 64 M100 149 L417 118",
          );
          ctx.stroke(path);
        } else {
          ctx.strokeStyle = "#cd2727";
          ctx.fillStyle = "#cd2727";
          ctx.strokeRect(21, 15, 438, 146);
          ctx.lineWidth = 3;
          ctx.strokeRect(32, 26, 416, 124);
          ctx.font = "bold 63px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("REVIEWED", 240, 111, 382);
        }
        return canvas.toDataURL("image/png");
      }

      for (const [pageIndex, type] of (["signature", "stamp"] as const).entries()) {
        const imageDataUrl = drawMark(type);
        await client.addAnnotation({
          id: type,
          pageIndex,
          rect: { x: 0.1, y: 0.48, width: 0.4, height: 0.2 },
          color: { r: 20, g: 20, b: 20, a: 255 },
          author: null,
          createdAt: null,
          kind:
            type === "signature"
              ? { type, imageDataUrl }
              : { type, label: "REVIEWED", imageDataUrl },
        });
      }

      let pending: Promise<{ name: string; code: string } | null> | undefined;
      const save = () => client.saveDocument({ includeAnnotations: true, flatten: true });
      function waitFor(signal: string) {
        return new Promise<void>((resolve, reject) => {
          port.onmessage = ({ data }) => {
            if (data === signal) resolve();
            else reject(new Error(`Expected ${signal} while preparing images, received ${data}`));
          };
        });
      }

      async function getState() {
        const pages: string[] = [];
        for (let i = 0; i < pageCount; i++) pages.push((await client.getPageText(i)).fullText);
        const annotations = (await client.listAnnotations()).map(({ id, kind, pageIndex }) => ({
          id,
          type: kind.type,
          pageIndex,
        }));
        return { pageCount, pages, annotations };
      }

      // Inspect only the signature box. The fallback text and borders are neutral.
      function detectMarks(rgba: Uint8ClampedArray) {
        let blue = 0;
        let red = 0;
        for (let y = 211; y < 300; y++) {
          for (let x = 60; x < 300; x++) {
            const i = (y * 600 + x) * 4;
            blue += Number(rgba[i + 2] > 160 && rgba[i] < 90);
            red += Number(rgba[i] > 160 && rgba[i + 2] < 90);
          }
        }
        return { signature: blue > 200, stamp: red > 200 };
      }

      return {
        getState,
        async startSave() {
          const armed = waitFor("armed");
          port.postMessage("arm");
          await armed;
          const paused = waitFor("paused");
          pending = save().then(
            () => null,
            (error) => ({ name: error.name, code: error.code }),
          );
          await Promise.race([
            paused,
            pending.then(() => {
              throw new Error("Save completed before preparing a PNG");
            }),
          ]);
        },
        async move() {
          pageCount = (await client.movePage(0, 1)).pageCount;
        },
        async replace() {
          pageCount = (await client.open(encode(replacement), "updated-brief.pdf")).pageCount;
        },
        finish() {
          if (!pending) throw new Error("No save in progress");
          port.postMessage("release");
          return pending;
        },
        async saveCopy() {
          return Array.from(await save());
        },
        async inspectCopy(bytes: number[]) {
          await client.close();
          pageCount = (await client.open(new Uint8Array(bytes), "saved.pdf")).pageCount;
          const marks = [];
          for (let page = 0; page < pageCount; page++) {
            marks.push(detectMarks(await client.render(page, 600, 440, 0)));
          }
          return { ...(await getState()), marks };
        },
        dispose() {
          port.close();
          client.dispose();
        },
      };
    },
    {
      channel,
      url: `/@fs/${core}`,
      original: buildPdf(["Author approval", "Review stamp"]),
      replacement: buildPdf(["Updated brief"]),
    },
  );
  const copy = async () => Buffer.from(await session.evaluate((s) => s.saveCopy()));
  return {
    getState: () => session.evaluate((s) => s.getState()),
    startSave: () => session.evaluate((s) => s.startSave()),
    move: () => session.evaluate((s) => s.move()),
    replace: () => session.evaluate((s) => s.replace()),
    finish: () => session.evaluate((s) => s.finish()),
    preview: copy,
    retry: copy,
    inspectCopy: (bytes: Buffer) =>
      session.evaluate((s, bytes) => s.inspectCopy(bytes), [...bytes]),
    async dispose() {
      await session.evaluate((s) => s.dispose());
      await session.dispose();
    },
  };
}
