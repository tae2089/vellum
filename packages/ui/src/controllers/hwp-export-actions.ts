import {
  type HwpExportFormat,
  isHwpEncryptionSupportedFormat,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { triggerBlobDownload } from "./blob-download.js";
import { downloadState } from "./document-io.js";
import type { HwpEditState } from "./hwp-edit-controller.js";
import { dispatchOperationError } from "./load-failure.js";

const HWP_EXPORT_MIME: Record<HwpExportFormat | "pdf", string> = {
  hwp: "application/x-hwp",
  hwpx: "application/haansofthwpx",
  hml: "application/haansofthml",
  pdf: "application/pdf",
};

export function deriveHwpExportFileName(
  title: string | undefined,
  ext: HwpExportFormat | "pdf",
): string {
  const raw = title?.trim() || "document";
  const base = raw.replace(/\.(?:hwpx?|hml|pdf)$/i, "").trim() || "document";
  return `${base}.${ext}`;
}

export function validateHwpExportPassword(
  format: HwpExportFormat | "pdf",
  password: string,
  confirmPassword: string,
  messages: VellumUiMessages,
): { ok: true; password?: string } | { ok: false; error: string } {
  const hasAny = password.length > 0 || confirmPassword.length > 0;
  if (format === "pdf" || !isHwpEncryptionSupportedFormat(format)) {
    if (hasAny) {
      return {
        ok: false,
        error:
          messages.hwpPasswordUnsupportedHml ??
          "Password encryption is only supported for HWP and HWPX.",
      };
    }
    return { ok: true };
  }
  if (hasAny && password !== confirmPassword) {
    return {
      ok: false,
      error: messages.hwpPasswordMismatchError ?? "Export passwords do not match.",
    };
  }
  return password.length > 0 ? { ok: true, password } : { ok: true };
}

export async function runHwpExportAction(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  password: string,
  confirmPassword: string,
  clearPasswordInputs: () => void,
  messages: VellumUiMessages,
): Promise<boolean> {
  if (!viewer) return false;
  const format = state.exportFormat;
  const checked = validateHwpExportPassword(format, password, confirmPassword, messages);
  clearPasswordInputs();
  if (!checked.ok) {
    state.banners = [{ kind: "error", message: checked.error }];
    viewer.requestUpdate();
    return false;
  }
  try {
    const title = viewer.viewerState?.document?.title;
    if (format === "pdf") {
      const bytes = await viewer.getEngine().exportHwpPdf();
      triggerBlobDownload(
        new Blob([new Uint8Array(bytes)], { type: HWP_EXPORT_MIME.pdf }),
        deriveHwpExportFileName(title, "pdf"),
      );
      state.banners = [
        { kind: "success", message: messages.hwpExportPdfNotice ?? "Exported as PDF." },
      ];
      viewer.requestUpdate();
      return true;
    }
    const engine = viewer.getEngine();
    const generation = engine.getDocumentGeneration?.();
    const revision = engine.getEditRevision();
    const result = await engine.exportHwp({
      format,
      password: checked.password,
      includeReport: true,
    });
    triggerBlobDownload(
      new Blob([new Uint8Array(result.bytes)], { type: HWP_EXPORT_MIME[format] }),
      deriveHwpExportFileName(title, format),
    );
    if (engine.getDocumentGeneration?.() === generation && engine.getEditRevision() === revision) {
      downloadState(engine).unsaved = false;
    }
    const nextBanners: HwpEditState["banners"] = [
      {
        kind: "success",
        message: result.encrypted
          ? (messages.hwpExportEncryptedNotice ?? "Exported with password encryption.")
          : (messages.hwpExportPlaintextNotice ?? "Exported without encryption."),
      },
    ];
    if (result.contentLoss && result.contentLoss.items.length > 0) {
      nextBanners.push({
        kind: "warning",
        message: `${messages.hwpContentLossWarning ?? "Content changes"}: ${result.contentLoss.items.join(", ")}`,
      });
    }
    state.banners = nextBanners;
    viewer.requestUpdate();
    return true;
  } catch (err) {
    clearPasswordInputs();
    state.banners = [
      { kind: "error", message: messages.hwpExportFailedNotice ?? "Export failed." },
    ];
    dispatchOperationError(viewer, err);
    viewer.requestUpdate();
    return false;
  }
}
