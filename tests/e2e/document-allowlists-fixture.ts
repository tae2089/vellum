import path from "node:path";
import type { Page } from "@playwright/test";

export const core = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const artwork = "https://artwork.invalid";

// The document is self-contained apart from optional stationery and a brand mark.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
  width="480" height="252" viewBox="0 0 480 252">
  <style>
    .paper { fill: url("${artwork}/paper.svg#grid") #f1f5f9; }
  </style>
  <rect class="paper" width="480" height="252" fill="#f1f5f9"/>
  <rect width="480" height="76" fill="#142b4e"/>
  <text x="24" y="47" font-family="sans-serif" font-size="24" font-weight="700" fill="#ffffff">Quarterly plan</text>
  <circle cx="438" cy="38" r="16" fill="#2ec4b6"/>
  <image x="426" y="26" width="24" height="24" href="${artwork}/brand.png"/>
  <g fill="#142b4e" font-family="sans-serif" font-size="16">
    <text x="24" y="121">Planning</text>
    <text x="24" y="168">Design</text>
    <text x="24" y="215">Delivery</text>
  </g>
  <g fill="#dae4f1">
    <rect x="144" y="106" width="310" height="15" rx="7"/>
    <rect x="144" y="153" width="310" height="15" rx="7"/>
    <rect x="144" y="200" width="310" height="15" rx="7"/>
  </g>
  <rect x="144" y="106" width="310" height="15" rx="7" fill="#2b60bb"/>
  <rect x="144" y="153" width="215" height="15" rx="7" fill="#2ec4b6"/>
  <rect x="144" y="200" width="90" height="15" rx="7" fill="#2b60bb"
    style="fill: url('${artwork}/palette.svg#accent') #2b60bb"/>
  <image x="24" y="224" width="88" height="16" xlink:href="${artwork}/footer.png"/>
</svg>`;

export async function blockArtworkRequests(page: Page) {
  let attempts = 0;
  await page.context().route(
    (url) => /^https?:$/.test(url.protocol) && url.hostname !== "localhost",
    (route) => {
      attempts++;
      return route.abort();
    },
  );
  return () => attempts;
}

export async function renderDocumentPreview(page: Page) {
  const attempts = await blockArtworkRequests(page);
  await page.goto("/");
  const result = await page.evaluate(
    async ({ api, svg, artwork }) => {
      const { sanitizeDocumentSvgExternalRefs }: typeof import("../../packages/core/src/index.js") =
        await import(api);
      const cleaned = sanitizeDocumentSvgExternalRefs(svg);
      const parsed = new DOMParser().parseFromString(cleaned, "image/svg+xml");
      if (!(parsed.documentElement instanceof SVGSVGElement))
        throw new Error("Expected a document SVG");

      // Inline SVG can load resources. Exercise that path before checking raster output.
      const preview = document.importNode(parsed.documentElement, true);
      document.body.replaceChildren(preview);
      await document.fonts.ready;
      const lines = Array.from(preview.querySelectorAll("text"), (element) => {
        const bounds = element.getBBox();
        return { label: element.textContent, laidOut: bounds.width > 0 && bounds.height > 0 };
      });

      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleaned)}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing preview canvas");
      ctx.drawImage(image, 0, 0);
      const pixel = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      const title = ctx.getImageData(24, 16, 185, 43).data;
      let white = 0;
      for (let i = 0; i < title.length; i += 4) {
        if (title[i] > 220 && title[i + 1] > 220 && title[i + 2] > 220 && title[i + 3] > 240)
          white++;
      }
      return {
        externalReferences: cleaned.includes(artwork),
        lines,
        width: canvas.width,
        height: canvas.height,
        titlePainted: white > 50,
        heading: pixel(8, 32),
        circle: pixel(438, 38),
        progress: pixel(182, 113),
      };
    },
    { api: core, svg, artwork },
  );
  return { result, attempts };
}
