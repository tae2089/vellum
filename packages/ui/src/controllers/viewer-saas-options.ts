export interface SaasViewerOptions {
  disableForms: boolean;
  disableTextSelection: boolean;
  keepSelectedTool: boolean;
  disableContextMenu: boolean;
  redactionFillColor: string;
  redactionOutlineColor: string;
}

export const DEFAULT_SAAS_VIEWER_OPTIONS: SaasViewerOptions = {
  disableForms: false,
  disableTextSelection: false,
  keepSelectedTool: false,
  disableContextMenu: false,
  redactionFillColor: "#000000",
  redactionOutlineColor: "#ef4444",
};

/**
 * Applies SaaS viewer compatibility CSS custom properties to `<vellum-viewer>` host (#1038).
 */
export function applySaasViewerHostStyles(
  host: { style: { setProperty(name: string, value: string): void } },
  options: Partial<SaasViewerOptions>,
): void {
  const fill = options.redactionFillColor || DEFAULT_SAAS_VIEWER_OPTIONS.redactionFillColor;
  const outline =
    options.redactionOutlineColor || DEFAULT_SAAS_VIEWER_OPTIONS.redactionOutlineColor;
  host.style.setProperty("--vellum-redaction-fill", fill);
  host.style.setProperty("--vellum-redaction-outline", outline);
  host.style.setProperty("--vellum-text-select", options.disableTextSelection ? "none" : "text");
  host.style.setProperty("--vellum-text-cursor", options.disableTextSelection ? "default" : "text");
  host.style.setProperty("--vellum-forms-display", options.disableForms ? "none" : "block");
}

export function shouldBlockContextMenu(options: Partial<SaasViewerOptions>): boolean {
  return options.disableContextMenu === true;
}

export function shouldKeepToolAfterAction(options: Partial<SaasViewerOptions>): boolean {
  return options.keepSelectedTool === true;
}

/** Handles `contextmenu` blocking and SaaS CSS variables cleanly outside `vellum-viewer.ts`. */
export function bindViewerSaasContextMenu(
  host: EventTarget &
    Partial<SaasViewerOptions> & { style: { setProperty(name: string, value: string): void } },
): void {
  applySaasViewerHostStyles(host, host);
  host.addEventListener("contextmenu", handleContextMenu);
}

function handleContextMenu(this: EventTarget & Partial<SaasViewerOptions>, event: Event): void {
  if (shouldBlockContextMenu(this)) event.preventDefault();
}

import { handleViewerSrcChange } from "./viewer-lifecycle.js";
import { type RecoveryHost, syncViewerRecovery } from "./viewer-recovery.js";

export function runViewerUpdatedHooks(
  host: {
    src: string;
    isConnected?: boolean;
    maxCachedPages: number;
    viewMode: string;
    loadDocument(source: string): Promise<void>;
    clearDocument(): void;
  },
  changed: Map<string, unknown>,
  deps: {
    mountRt: {
      initialSrcLoadedInConnect: string | null;
      // A pending URL request supersedes the last successfully loaded file.
      hasNonStringRequest?: boolean;
    };
    setLimit: (n: number) => void;
    setScrollSync: (enabled: boolean) => void;
    setupObserver: (force: boolean) => void;
  },
): void {
  if (changed.has("maxCachedPages") || changed.has("memoryBudgetBytes"))
    deps.setLimit(host.maxCachedPages);
  if (changed.has("viewMode")) deps.setScrollSync(host.viewMode !== "single");
  if (changed.has("src") && host.isConnected !== false) {
    handleViewerSrcChange(
      host.src,
      changed.get("src"),
      deps.mountRt.initialSrcLoadedInConnect,
      () => {
        deps.mountRt.initialSrcLoadedInConnect = null;
      },
      (s) => void host.loadDocument(s),
      () => host.clearDocument(),
      deps.mountRt.hasNonStringRequest,
    );
  }
  if (changed.has("viewerState")) deps.setupObserver(false);
  if (changed.has("autoRecover")) syncViewerRecovery(host as unknown as RecoveryHost, changed);
}
