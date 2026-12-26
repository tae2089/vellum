import pdfWorker from "../../packages/core/dist/worker/pdf-worker.js?worker&url";
import regexWorker from "../../packages/core/dist/worker/regex-worker.js?worker&url";

interface PolicyFactory {
  createPolicy(
    name: string,
    rules: { createScriptURL(input: string): string },
  ): {
    createScriptURL(input: string): { toString(): string };
  };
}

const trustedTypes = (window as Window & { trustedTypes?: PolicyFactory }).trustedTypes;
const report = {
  enforced: location.search !== "?baseline=1",
  trustedTypes: !!trustedTypes,
  worker: 0,
  regex: 0,
  pdfium: 0,
  core: 0,
  modules: 0,
  rejected: 0,
  violations: 0,
  styleViolations: 0,
  loads: 0,
  saves: 0,
  errors: 0,
};
export type CspReport = typeof report;
Object.defineProperty(window, "cspReport", { value: report });
document.addEventListener("securitypolicyviolation", (event) => {
  report.violations++;
  if (event.effectiveDirective.startsWith("style-src")) report.styleViolations++;
});

// Vite supplies the exact worker filenames from this build, including their hashes.
const allowed = new Map<string, "worker" | "regex" | "pdfium" | "core" | "modules">([
  [pdfWorker, "worker"],
  [regexWorker, "regex"],
  ["/vellum-assets/wasm/pdfium.mjs", "pdfium"],
  ["/vellum-assets/wasm/vellum_core.mjs", "core"],
  ["/assets/layers.js", "modules"],
  ["/assets/attachments.js", "modules"],
]);

function createScriptURL(input: string) {
  const url = new URL(input);
  const kind = allowed.get(url.pathname);
  if (!kind || url.href !== location.origin + url.pathname) {
    report.rejected++;
    throw new TypeError("Unexpected viewer script URL");
  }
  report[kind]++;
  return input;
}

async function mount() {
  const { VellumViewerElement } = await import("@vellum/ui");
  const viewer = new VellumViewerElement();
  if (report.enforced && trustedTypes) {
    viewer.trustedTypesPolicy = trustedTypes.createPolicy("vellum-host", { createScriptURL });
  }
  viewer.addEventListener("document-load", () => report.loads++);
  viewer.addEventListener("vellum-pdf-save", () => report.saves++);
  viewer.addEventListener("viewer-error", () => report.errors++);
  document.body.append(viewer);
}

void mount();
