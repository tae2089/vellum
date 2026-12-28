import type { DocumentInfo, PageInfo, RenderOptions, Rotation, VellumEngine } from "@vellum/core";
import { drawAnnotationsOnCanvas } from "./print-annotations.js";
import type { PrintPartialReason, PrintProgressEvent } from "./print-types.js";
import { isWorksheetComment } from "./worksheet-comment.js";

export interface EncodedPrintImage {
  url: string;
  isObjectUrl: boolean;
  orientation: "portrait" | "landscape";
  pageIndex: number;
  pixels: number;
}

export interface RenderPlan {
  pageIndices: number[];
  appliedScale: number;
  partialReason: PrintPartialReason;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

type PrintStock = NonNullable<DocumentInfo["printPages"]>[number]["paperSize"];

function paperStockSize(
  stock: PrintStock,
  orientation: "portrait" | "landscape",
): string | undefined {
  switch (stock) {
    case "letter":
    case "legal":
    case "a3":
    case "a4":
    case "a5":
      return `${stock} ${orientation}`;
    case "jis-b5":
      return orientation === "portrait" ? "182mm 257mm" : "257mm 182mm";
    default:
      return undefined;
  }
}

export function buildPrintDocumentHtml(
  imageUrls: string[],
  title: string,
  orientations?: Array<"portrait" | "landscape">,
  explicitPaperOrientation = false,
  paperStocks?: readonly PrintStock[],
): string {
  const stockRules = new Map<string, string>();
  const pages = imageUrls
    .map((url, idx) => {
      const orientation = orientations?.[idx] ?? "portrait";
      const style =
        orientation === "landscape" || explicitPaperOrientation ? ` ${orientation}` : "";
      const stock = paperStocks?.[idx];
      const size = paperStockSize(stock, orientation);
      const name = size ? `stock-${stock}-${orientation}` : "";
      if (name && size)
        stockRules.set(
          name,
          `@page ${name} { size: ${size}; margin: 0; } .print-page.${name} { page: ${name}; }`,
        );
      return `<div class="print-page${style}${name ? ` ${name}` : ""}"><img src="${url}" alt="Page ${idx + 1}" /></div>`;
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
      @page portrait { size: portrait; margin: 0; }
      html, body { margin: 0; padding: 0; background: #ffffff; }
      .print-page { width: 100vw; height: 100vh; page-break-after: always; break-after: page; break-inside: avoid; display: flex; align-items: center; justify-content: center; overflow: hidden; }
      .print-page.landscape { page: landscape; }
      .print-page.portrait { page: portrait; }
      ${[...stockRules.values()].join("\n      ")}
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

function canUseObjectUrls(canvas: HTMLCanvasElement): boolean {
  return (
    typeof canvas.toBlob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    typeof URL.revokeObjectURL === "function"
  );
}

async function encodeCanvasImage(
  canvas: HTMLCanvasElement,
): Promise<{ url: string; isObjectUrl: boolean }> {
  if (canUseObjectUrls(canvas)) {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((result) => resolve(result), "image/png");
      } catch {
        resolve(null);
      }
    });
    if (blob) return { url: URL.createObjectURL(blob), isObjectUrl: true };
  }
  return { url: canvas.toDataURL("image/png"), isObjectUrl: false };
}

export function releasePrintImages(
  images: EncodedPrintImage[],
  onAssetsReleased?: (count: number) => void,
): number {
  if (images.length === 0) return 0;
  const count = images.length;
  for (const image of images) {
    if (
      image.isObjectUrl &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      URL.revokeObjectURL(image.url);
    }
    image.url = "";
  }
  images.length = 0;
  onAssetsReleased?.(count);
  return count;
}

export async function waitForFrameImages(frameDoc: Document, signal?: AbortSignal): Promise<void> {
  if (typeof frameDoc.querySelectorAll !== "function") return;
  const imgs = Array.from(frameDoc.querySelectorAll("img"));
  if (imgs.length === 0) return;
  await new Promise<void>((resolve) => {
    let pending = 0;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 1500);
    signal?.addEventListener("abort", done, { once: true });
    for (const img of imgs) {
      if (img.complete) continue;
      pending++;
      const onFinish = () => {
        pending--;
        if (pending <= 0) done();
      };
      img.addEventListener("load", onFinish, { once: true });
      img.addEventListener("error", onFinish, { once: true });
    }
    if (pending === 0) done();
  });
}

function checkStop(
  isActive: () => boolean,
  signal?: AbortSignal,
): "cancelled" | "aborted-doc-changed" | null {
  if (signal?.aborted) return "cancelled";
  if (!isActive()) return "aborted-doc-changed";
  return null;
}

interface CanvasArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Draws over the reported page area, or over the whole canvas when none was reported. */
async function drawInPageArea(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  area: CanvasArea & { clip?: CanvasArea },
  draw: (width: number, height: number) => Promise<unknown>,
): Promise<void> {
  if (area.width <= 0 || area.height <= 0) {
    await draw(canvas.width, canvas.height);
    return;
  }
  ctx.save();
  try {
    if (area.clip) {
      ctx.beginPath();
      ctx.rect(area.clip.x, area.clip.y, area.clip.width, area.clip.height);
      ctx.clip();
    }
    ctx.translate(area.x, area.y);
    await draw(area.width, area.height);
  } finally {
    ctx.restore();
  }
}

async function renderSinglePrintPage(args: {
  engine: VellumEngine;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  allAnnotations: Awaited<ReturnType<VellumEngine["listAnnotations"]>>;
  pageIdx: number;
  sourcePageIndex?: number;
  appliedScale: number;
  rotation: Rotation;
  includeAnnotations: boolean;
  totalPixels: number;
  maxTotalPixels: number;
  isActive: () => boolean;
  signal?: AbortSignal;
  locale?: RenderOptions["locale"];
}): Promise<
  | { status: "ok"; image: EncodedPrintImage }
  | { status: "budget-capped" | "cancelled" | "aborted-doc-changed" }
> {
  const { engine, canvas, ctx, pageIdx, appliedScale, rotation, includeAnnotations } = args;
  // A format with its own print layout says where the page we know from the screen went.
  const sourceIndex = args.sourcePageIndex ?? pageIdx;
  let area: CanvasArea & { clip?: CanvasArea } = { x: 0, y: 0, width: 0, height: 0 };
  await engine.renderPage(sourceIndex, canvas, {
    scale: appliedScale,
    rotation,
    devicePixelRatio: 1,
    // Printing composites the annotations itself when they are included.
    hideOverlayText: includeAnnotations,
    locale: args.locale,
    print: {
      ...(args.sourcePageIndex === undefined ? {} : { printPageIndex: pageIdx }),
      onPageArea: (reported) => {
        area = reported;
      },
    },
  });
  const stopAfterRender = checkStop(args.isActive, args.signal);
  if (stopAfterRender) return { status: stopAfterRender };

  const pagePixels = Math.max(0, canvas.width) * Math.max(0, canvas.height);
  if (pagePixels > 0 && args.totalPixels + pagePixels > args.maxTotalPixels) {
    return { status: "budget-capped" };
  }
  if (ctx && includeAnnotations) {
    const doc = engine.getState().document;
    const pageAnnots = args.allAnnotations.filter(
      (a) => a.pageIndex === sourceIndex && !a.inReplyTo && !isWorksheetComment(a, doc?.mimeType),
    );
    if (pageAnnots.length > 0) {
      const page = doc?.pages?.[sourceIndex];
      await drawInPageArea(ctx, canvas, area, (width, height) =>
        drawAnnotationsOnCanvas(
          ctx,
          pageAnnots,
          width,
          height,
          rotation,
          printAnnotationScale(page, height, rotation, appliedScale),
          page?.rotation,
        ),
      );
    }
  }
  const stopAfterAnnot = checkStop(args.isActive, args.signal);
  if (stopAfterAnnot) return { status: stopAfterAnnot };

  const encoded = await encodeCanvasImage(canvas);
  return {
    status: "ok",
    image: {
      url: encoded.url,
      isObjectUrl: encoded.isObjectUrl,
      orientation: canvas.width > canvas.height ? "landscape" : "portrait",
      pageIndex: pageIdx,
      pixels: pagePixels,
    },
  };
}

export async function renderPrintPages(args: {
  engine: VellumEngine;
  plan: RenderPlan;
  rotation: Rotation;
  includeAnnotations: boolean;
  maxTotalPixels: number;
  printPages?: DocumentInfo["printPages"];
  /** The viewer's language, for text drawn into pages such as chart notices (#3386). */
  locale?: RenderOptions["locale"];
  isActive: () => boolean;
  signal?: AbortSignal;
  onProgress?: (progress: PrintProgressEvent) => void;
  onAssetsReleased?: (count: number) => void;
}): Promise<{
  images: EncodedPrintImage[];
  totalPixels: number;
  budgetCapped: boolean;
  status: "ready" | "cancelled" | "aborted-doc-changed";
}> {
  const { engine, plan, rotation, includeAnnotations, maxTotalPixels, isActive, signal } = args;
  const allAnnotations =
    includeAnnotations && engine.listAnnotations
      ? await engine.listAnnotations().catch(() => [])
      : [];
  const earlyStop = checkStop(isActive, signal);
  if (earlyStop) return { images: [], totalPixels: 0, budgetCapped: false, status: earlyStop };

  const canvas = document.createElement("canvas");
  let ctx = canvas.getContext?.("2d") ?? null;
  const images: EncodedPrintImage[] = [];
  let totalPixels = 0;
  let budgetCapped = false;
  let completed = false;
  try {
    for (let i = 0; i < plan.pageIndices.length; i++) {
      const stopBefore = checkStop(isActive, signal);
      if (stopBefore) {
        return { images: [], totalPixels: 0, budgetCapped: false, status: stopBefore };
      }
      const pageIdx = plan.pageIndices[i];
      args.onProgress?.({
        renderedPages: i,
        totalPages: plan.pageIndices.length,
        currentPageIndex: pageIdx,
        accumulatedPixels: totalPixels,
        maxTotalPixels,
      });
      const step = await renderSinglePrintPage({
        engine,
        canvas,
        ctx,
        allAnnotations,
        pageIdx,
        sourcePageIndex: args.printPages?.[pageIdx]?.sourcePageIndex,
        appliedScale: plan.appliedScale,
        rotation,
        includeAnnotations,
        totalPixels,
        maxTotalPixels,
        isActive,
        signal,
        locale: args.locale,
      });
      if (step.status === "budget-capped") {
        budgetCapped = true;
        break;
      }
      if (step.status !== "ok") {
        return { images: [], totalPixels: 0, budgetCapped: false, status: step.status };
      }
      images.push(step.image);
      const stopAfterEncode = checkStop(isActive, signal);
      if (stopAfterEncode) {
        return { images: [], totalPixels: 0, budgetCapped: false, status: stopAfterEncode };
      }
      totalPixels += step.image.pixels;
      args.onProgress?.({
        renderedPages: i + 1,
        totalPages: plan.pageIndices.length,
        currentPageIndex: pageIdx,
        accumulatedPixels: totalPixels,
        maxTotalPixels,
      });
    }
    completed = true;
    return { images, totalPixels, budgetCapped, status: "ready" };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    ctx = null;
    if (!completed) {
      releasePrintImages(images, args.onAssetsReleased);
    }
  }
}
