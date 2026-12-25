import type { Rotation, VellumEngine } from "@vellum/core";

export const DEFAULT_PRINT_SCALE = 2;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildPrintDocumentHtml(imageUrls: string[], title: string): string {
  const pages = imageUrls
    .map((url, idx) => `<div class="print-page"><img src="${url}" alt="Page ${idx + 1}" /></div>`)
    .join("");

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title || "Document")}</title>
    <style>
      @page { margin: 0; }
      html, body { margin: 0; padding: 0; background: #ffffff; }
      .print-page { page-break-after: always; display: flex; justify-content: center; }
      .print-page:last-child { page-break-after: auto; }
      img { max-width: 100%; height: auto; display: block; }
    </style>
  </head>
  <body>${pages}</body>
</html>`;
}

export async function printDocumentHighDpi(
  engine: VellumEngine,
  options?: { scale?: number; rotation?: Rotation },
): Promise<number> {
  const doc = engine.getState().document;
  if (!doc || doc.pageCount === 0) {
    return 0;
  }
  const isSameDoc = () => engine.getState().loaded && engine.getState().document === doc;

  const scale = options?.scale ?? DEFAULT_PRINT_SCALE;
  const rotation = options?.rotation ?? engine.getState().rotation;
  const canvas = document.createElement("canvas");
  const images: string[] = [];

  try {
    for (let i = 0; i < doc.pageCount; i++) {
      if (!isSameDoc()) return 0;
      await engine.renderPage(i, canvas, { scale, rotation, devicePixelRatio: 1 });
      if (!isSameDoc()) return 0;
      images.push(canvas.toDataURL("image/png"));
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  if (!isSameDoc()) return 0;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);

  const frameDoc = iframe.contentDocument;
  const frameWin = iframe.contentWindow;
  if (!frameDoc || !frameWin || !isSameDoc()) {
    iframe.remove();
    return 0;
  }

  frameDoc.open();
  frameDoc.write(buildPrintDocumentHtml(images, doc.title));
  frameDoc.close();

  await new Promise<void>((resolve) => {
    setTimeout(() => {
      try {
        if (!isSameDoc()) return;
        frameWin.focus();
        frameWin.print();
      } finally {
        iframe.remove();
        resolve();
      }
    }, 50);
  });
  return isSameDoc() ? images.length : 0;
}
