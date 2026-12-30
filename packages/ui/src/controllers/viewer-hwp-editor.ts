import type { HwpEditOperation, HwpExportFormat } from "@vellum-sdk/core";
import { html, type TemplateResult } from "lit";
import type { HwpExportEventDetail, VellumHwpEditorElement } from "../components/hwp-editor.js";
import type { VellumToolsHubElement } from "../components/tools-hub-panel.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { triggerBlobDownload } from "./blob-download.js";
import { dispatchOperationError } from "./load-failure.js";

const HWP_MIME_TYPES = new Set([
  "application/x-hwp",
  "application/haansofthwpx",
  "application/haansofthml",
]);

const HWP_EXPORT_MIME: Record<HwpExportFormat | "pdf", string> = {
  hwp: "application/x-hwp",
  hwpx: "application/haansofthwpx",
  hml: "application/haansofthml",
  pdf: "application/pdf",
};

export function isHwpMimeType(mimeType?: string): boolean {
  return typeof mimeType === "string" && HWP_MIME_TYPES.has(mimeType.toLowerCase());
}

export function deriveHwpExportFileName(
  title: string | undefined,
  ext: HwpExportFormat | "pdf",
): string {
  const raw = title?.trim() || "document";
  const base = raw.replace(/\.(?:hwpx?|hml|pdf)$/i, "").trim() || "document";
  return `${base}.${ext}`;
}

function resolveViewerHost(hub: VellumToolsHubElement): VellumViewerElement | undefined {
  const root = hub.getRootNode() as Partial<ShadowRoot>;
  const host = root.host as VellumViewerElement | undefined;
  return host?.localName === "vellum-viewer" ? host : undefined;
}

async function handleHwpEdit(
  viewer: VellumViewerElement | undefined,
  command: HwpEditOperation,
): Promise<void> {
  if (!viewer || viewer.readOnly) return;
  try {
    await viewer.getEngine().applyHwpEdit(command);
    viewer.refreshAfterDocumentChange();
  } catch (error) {
    dispatchOperationError(viewer, error);
  }
}

async function handleHwpExport(
  viewer: VellumViewerElement | undefined,
  event: CustomEvent<HwpExportEventDetail>,
): Promise<void> {
  if (!viewer) return;
  const editor = event.currentTarget as VellumHwpEditorElement | null;
  const detail = event.detail;
  try {
    const result = await viewer.getEngine().exportHwp({
      format: detail.format,
      password: detail.password,
      includeReport: detail.includeReport,
    });
    editor?.setExportResult(detail.requestId, result);
    const title = viewer.viewerState?.document?.title;
    triggerBlobDownload(
      new Blob([new Uint8Array(result.bytes)], { type: HWP_EXPORT_MIME[detail.format] }),
      deriveHwpExportFileName(title, detail.format),
    );
  } catch (error) {
    editor?.setExportError(detail.requestId);
    dispatchOperationError(viewer, error);
  }
}

async function handleHwpExportPdf(viewer: VellumViewerElement | undefined): Promise<void> {
  if (!viewer) return;
  try {
    const bytes = await viewer.getEngine().exportHwpPdf();
    const title = viewer.viewerState?.document?.title;
    triggerBlobDownload(
      new Blob([new Uint8Array(bytes)], { type: HWP_EXPORT_MIME.pdf }),
      deriveHwpExportFileName(title, "pdf"),
    );
  } catch (error) {
    dispatchOperationError(viewer, error);
  }
}

export function renderViewerHwpEditor(hub: VellumToolsHubElement): TemplateResult {
  const viewer = resolveViewerHost(hub);
  const pageIndex = Math.max(0, (viewer?.viewerState?.currentPage ?? 1) - 1);
  const paragraphText = viewer?.renderer.pageTexts.get(pageIndex)?.fullText ?? "";
  return html`<vellum-hwp-editor
    .locale=${hub.locale}
    .paragraphText=${paragraphText}
    @hwp-edit=${(e: CustomEvent<HwpEditOperation>) => {
      void handleHwpEdit(viewer, e.detail);
    }}
    @hwp-export=${(e: CustomEvent<HwpExportEventDetail>) => {
      void handleHwpExport(viewer, e);
    }}
    @hwp-export-pdf=${() => {
      void handleHwpExportPdf(viewer);
    }}
  ></vellum-hwp-editor>`;
}
