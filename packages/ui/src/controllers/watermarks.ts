import {
  type Annotation,
  canCreateAnnotation,
  type PageInfo,
  type VellumEngine,
} from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";
import { queueAnnotationChange } from "./annotation-edits.js";
import { createAnnotationId } from "./annotation-filter.js";
import { createWatermarkAnnotation, parseHexColor } from "./annotation-presets.js";

export const DEFAULT_WATERMARK = {
  text: "CONFIDENTIAL",
  opacity: 0.18,
  colorHex: "#64748b",
  rotationDeg: -35,
};

export interface WatermarkInput {
  text: string;
  /** 0 to 1. */
  opacity: number;
  colorHex?: string;
  rotationDeg?: number;
  allPages: boolean;
}

export function clampWatermarkRotation(deg?: number): number {
  if (deg === undefined || !Number.isFinite(deg)) return DEFAULT_WATERMARK.rotationDeg;
  return Math.max(-180, Math.min(180, Math.round(deg)));
}

/** Resolves to false when nothing was added. */
export type AddWatermark = (watermark: WatermarkInput) => Promise<boolean>;

function escapeXml(value: string): string {
  return [...value]
    .filter((char) => char >= " ")
    .join("")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
}

/** The full page in unrotated PDF user space, as XFDF expects it. */
function pageRect({ cropBox, rotation, width, height }: PageInfo): string {
  if (cropBox) return cropBox.join(",");
  return rotation % 180 === 0 ? `0,0,${width},${height}` : `0,0,${height},${width}`;
}

function watermarkXfdf(pages: readonly PageInfo[], marks: readonly Annotation[]): string {
  const items = marks.map(({ id, pageIndex, author, createdAt, color, kind }) => {
    const page = pages[pageIndex];
    if (!page || kind.type !== "watermark") return "";
    const hex = [color.r, color.g, color.b].map((c) => c.toString(16).padStart(2, "0")).join("");
    const title = author ? ` title="${escapeXml(author)}"` : "";
    return `<watermark page="${pageIndex}" rect="${pageRect(page)}" name="${id}" color="#${hex}"${title} date="${createdAt}" wm-opacity="${kind.opacity}" rotation="${kind.rotationDeg}"><contents>${escapeXml(kind.text)}</contents></watermark>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>${items.join("")}</annots></xfdf>`;
}

export function insertWatermark(
  annotations: AnnotationController,
  engine: VellumEngine,
  { text, opacity, colorHex, rotationDeg, allPages }: WatermarkInput,
): Promise<boolean> {
  const { document, currentPage } = engine.getState();
  const label = text.trim();
  const color = colorHex ? parseHexColor(colorHex) : undefined;
  const rotation = clampWatermarkRotation(rotationDeg);
  const create = (pageIndex: number) =>
    createWatermarkAnnotation(
      createAnnotationId("wm"),
      pageIndex,
      label,
      opacity,
      rotation,
      annotations.permissions.currentUser ?? null,
      color,
    );
  return queueAnnotationChange(annotations, engine, async () => {
    if (!document || !label || !canCreateAnnotation(annotations.permissions)) return false;
    if (!allPages) return !!(await engine.addAnnotation(create(Math.max(0, currentPage - 1))));
    // One merge is one undo step. Adding page by page would take one step for each page, and
    // a long document would push the user's earlier edits out of the undo history.
    const marks = document.pages.map((page) => create(page.pageIndex));
    return (await engine.importXfdf(watermarkXfdf(document.pages, marks), { mode: "merge" })) > 0;
  });
}

export function createAddWatermark(host: {
  annotations: AnnotationController;
  getEngine: () => VellumEngine;
  emitMutation: (result: Promise<unknown>) => void;
}): AddWatermark {
  return (watermark) => {
    const added = insertWatermark(host.annotations, host.getEngine(), watermark);
    host.emitMutation(added);
    return added;
  };
}
