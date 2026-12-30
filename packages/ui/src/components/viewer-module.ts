import { importBundled, type TrustedTypesPolicyLike, VellumError } from "@vellum-sdk/core";
import { nothing, type TemplateResult } from "lit";
import { AsyncDirective, directive } from "lit/async-directive.js";
import type { ToolsHubTab } from "./tools-hub-panel.js";

export interface ViewerModuleOptions {
  trustedTypesPolicy?: TrustedTypesPolicyLike;
  onModuleError?: (error: VellumError) => void;
}

type ModuleName = ToolsHubTab | "signature" | "password";

function loadModule(name: ModuleName, policy?: TrustedTypesPolicyLike) {
  const load = (path: string, loadBundled: () => Promise<unknown>) =>
    importBundled(policy, import.meta.url, path, loadBundled);
  switch (name) {
    case "signature":
      return load("./signature-modal.js", () => import("./signature-modal.js"));
    case "password":
      return load("./password-modal.js", () => import("./password-modal.js"));
    case "layers":
      return load("./layer-panel.js", () => import("./layer-panel.js"));
    case "attachments":
      return load("./attachment-panel.js", () => import("./attachment-panel.js"));
    case "measurements":
      return load("./measurement-layer.js", () => import("./measurement-layer.js"));
    case "diff":
      return load("./vellum-diff-viewer.js", () => import("./vellum-diff-viewer.js"));
    case "security":
      return Promise.all([
        load("./encryption-dialog.js", () => import("./encryption-dialog.js")),
        load("./signer-workflow-panel.js", () => import("./signer-workflow-panel.js")),
      ]);
    case "hwp-edit":
      return load("./hwp-editor.js", () => import("./hwp-editor.js"));
  }
}

interface ModuleRequest {
  name: ModuleName;
  policy?: TrustedTypesPolicyLike;
  content: TemplateResult;
  failed: () => void;
  status: "loading" | "loaded" | "failed";
}

/** Keep approval local to the open dialog or tab, even if another viewer
 * has already registered the custom element in this window. */
class ViewerModule extends AsyncDirective {
  private current?: ModuleRequest;
  private deferred?: ModuleRequest;

  render(
    name: ModuleName,
    options: ViewerModuleOptions,
    content: TemplateResult,
    close: () => void,
  ) {
    const { trustedTypesPolicy: policy, onModuleError } = options;
    const failed = () => {
      close();
      onModuleError?.(new VellumError("WASM_LOAD_FAILED", "Could not load the viewer component."));
    };
    if (this.current?.name !== name || this.current.policy !== policy) {
      this.current = { name, policy, content, failed, status: "loading" };
      void this.load(this.current);
    } else {
      this.current.content = content;
      this.current.failed = failed;
    }
    // With no policy the browser can upgrade the tag in place as before.
    return this.current.status === "loaded" || (!policy && this.current.status === "loading")
      ? content
      : nothing;
  }

  private async load(request: ModuleRequest) {
    try {
      await loadModule(request.name, request.policy);
      request.status = "loaded";
    } catch {
      request.status = "failed";
    }
    if (this.current !== request) return;
    if (this.isConnected) this.publish(request);
    else this.deferred = request;
  }

  private publish(request: ModuleRequest) {
    if (request.status === "failed") {
      this.setValue(nothing);
      request.failed();
    } else if (request.policy && request.status === "loaded") {
      this.setValue(request.content);
    }
  }

  protected override reconnected(): void {
    const pending = this.deferred;
    this.deferred = undefined;
    if (pending && this.current === pending) this.publish(pending);
  }
}

export async function loadEncryptionDialogModule(policy?: TrustedTypesPolicyLike): Promise<void> {
  await importBundled(
    policy,
    import.meta.url,
    "./encryption-dialog.js",
    () => import("./encryption-dialog.js"),
  );
  if (typeof customElements !== "undefined" && !customElements.get("vellum-encryption-dialog")) {
    await customElements.whenDefined("vellum-encryption-dialog");
  }
}

export const viewerModule = directive(ViewerModule);
