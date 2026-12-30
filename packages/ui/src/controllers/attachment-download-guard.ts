import type { PdfAttachment } from "@vellum-sdk/core";

export interface AttachmentDownloadGuardOptions {
  confirm: (attachment: PdfAttachment) => Promise<boolean>;
  getDocumentToken: () => string;
  save: (attachment: PdfAttachment) => void | Promise<void>;
}

/**
 * Reusable host confirmation wrapper for `<vellum-attachment-panel>`'s cancelable
 * `attachment-download` event. Discards stale approvals when the active document changes (#921).
 */
export function createAttachmentDownloadGuard(options: AttachmentDownloadGuardOptions) {
  return async (event: CustomEvent<{ attachment: PdfAttachment }>): Promise<boolean> => {
    event.preventDefault();
    const attachment = event.detail.attachment;
    const tokenAtStart = options.getDocumentToken();
    const approved = await options.confirm(attachment);
    if (!approved || options.getDocumentToken() !== tokenAtStart) {
      return false;
    }
    await options.save(attachment);
    return true;
  };
}
