import {
  getMessages,
  type PageInfo,
  type Rotation,
  type VellumEngine,
  type VellumLocale,
} from "@vellum/core";
import { drawAnnotationsOnCanvas } from "./print-annotations.js";

export const DEFAULT_PRINT_SCALE = 2;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildPrintDocumentHtml(
  imageUrls: string[],
  title: string,
  orientations?: Array<"portrait" | "landscape">,
): string {
  const pages = imageUrls
    .map((url, idx) => {
      const cls = orientations?.[idx] === "landscape" ? "print-page landscape" : "print-page";
      return `<div class="${cls}"><img src="${url}" alt="Page ${idx + 1}" /></div>`;
    })
    .join("");

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title || "Document")}</title>
    <style>
      @page { margin: 0; }
      @page landscape { size: landscape; margin: 0; }
      html, body { margin: 0; padding: 0; background: #ffffff; }
      .print-page { width: 100vw; height: 100vh; page-break-after: always; break-after: page; break-inside: avoid; display: flex; align-items: center; justify-content: center; overflow: hidden; }
      .print-page.landscape { page: landscape; }
      .print-page:last-child { page-break-after: auto; break-after: auto; }
      img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: block; }
    </style>
  </head>
  <body>${pages}</body>
</html>`;
}

// The engine may reduce the requested scale to fit its canvas limits. Page
// dimensions already reflect the PDF's own rotation, before viewer rotation.
export function printAnnotationScale(
  page: PageInfo | undefined,
  canvasHeight: number,
  rotation: Rotation,
  requested: number,
): number {
  const points = rotation === 90 || rotation === 270 ? page?.width : page?.height;
  return points && points > 0 && canvasHeight > 0 ? canvasHeight / points : requested;
}

async function renderPrintPages(
  engine: VellumEngine,
  pageIndices: readonly number[],
  scale: number,
  rotation: Rotation,
  includeAnnotations: boolean,
  isSameDoc: () => boolean,
): Promise<{ images: string[]; orientations: Array<"portrait" | "landscape"> } | null> {
  const allAnnotations =
    includeAnnotations && engine.listAnnotations
      ? await engine.listAnnotations().catch(() => [])
      : [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext?.("2d") ?? null;
  const images: string[] = [];
  const orientations: Array<"portrait" | "landscape"> = [];
  try {
    for (const pageIdx of pageIndices) {
      if (!isSameDoc()) return null;
      await engine.renderPage(pageIdx, canvas, { scale, rotation, devicePixelRatio: 1 });
      if (!isSameDoc()) return null;
      if (ctx && includeAnnotations) {
        const pageAnnots = allAnnotations.filter((a) => a.pageIndex === pageIdx && !a.inReplyTo);
        if (pageAnnots.length > 0) {
          const page = engine.getState().document?.pages?.[pageIdx];
          await drawAnnotationsOnCanvas(
            ctx,
            pageAnnots,
            canvas.width,
            canvas.height,
            rotation,
            printAnnotationScale(page, canvas.height, rotation, scale),
          );
        }
      }
      orientations.push(canvas.width > canvas.height ? "landscape" : "portrait");
      images.push(canvas.toDataURL("image/png"));
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
  return isSameDoc() ? { images, orientations } : null;
}

function resolvePrintPageIndices(pageCount: number, selectedPages?: readonly number[]): number[] {
  if (selectedPages === undefined) {
    return Array.from({ length: pageCount }, (_, i) => i);
  }
  if (selectedPages.length === 0) {
    throw new Error("Print page selection cannot be empty.");
  }
  for (const idx of selectedPages) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= pageCount) {
      throw new Error(`Invalid print page index: ${idx} (valid range: 0..${pageCount - 1}).`);
    }
  }
  return [...selectedPages];
}

export async function printDocumentHighDpi(
  engine: VellumEngine,
  options?: {
    /** Use a localized title only for the temporary print document. */
    genericPrintTitle?: boolean;
    locale?: VellumLocale;
    scale?: number;
    rotation?: Rotation;
    includeAnnotations?: boolean;
    /** Optional 0-based page indices to render and print in the given order (#934). */
    pageIndices?: readonly number[];
  },
): Promise<number> {
  const doc = engine.getState().document;
  if (!doc || doc.pageCount === 0) return 0;
  const title = options?.genericPrintTitle
    ? getMessages(options.locale).ui.genericPrintTitle
    : doc.title;
  const pageIndices = resolvePrintPageIndices(doc.pageCount, options?.pageIndices);
  const isSameDoc = () => engine.getState().loaded && engine.getState().document === doc;
  const rendered = await renderPrintPages(
    engine,
    pageIndices,
    options?.scale ?? DEFAULT_PRINT_SCALE,
    options?.rotation ?? engine.getState().rotation,
    options?.includeAnnotations ?? true,
    isSameDoc,
  );
  if (!rendered) return 0;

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
  frameDoc.write(buildPrintDocumentHtml(rendered.images, title, rendered.orientations));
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
  return isSameDoc() ? rendered.images.length : 0;
}
