// Wrap neither the event nor its detail. Cancellation must complete during dispatch.
function event(detail, options = {}) {
  return { detail, bubbles: true, composed: true, cancelable: false, origin: "host", ...options };
}
const diagnostics = {
  "viewer-error": event("{ message: string; code: VellumErrorCode }"),
  "viewer-diagnostic": event("VellumDiagnosticSummary", { bubbles: false, composed: false }),
};
export const workspaceEvents = { ...diagnostics };
export const viewerEvents = {
  ...diagnostics,
  "document-load": event("DocumentInfo"),
  "document-close": event('{ reason: "disconnected" }'),
  "page-change": event("{ page: number }"),
  "mask-authors-change": event("{ maskAuthors: boolean }"),
  "mask-form-values-change": event("{ maskFormValues: boolean }"),
  "vellum-external-link": event("ExternalLinkClickDetail", { origin: "link", cancelable: true }),
  "vellum-pdf-save": event("{ bytes: Uint8Array }"),
  "vellum-xfdf-export": event("{ xfdf: string }"),
  "vellum-print-result": event("PrintResult"),
  "control-state-change": event("ViewerControlState"),
};
