import type { PendingRedactionExportKind, VellumUiMessages } from "@vellum-sdk/core";
import { requestRemainingRedactionReview } from "../components/redaction-remaining-dialog.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";

/**
 * Prompts before interactive PDF save/print/flatten/extract when unredacted items may still
 * contain redacted information (#3966). Returns `true` only when the user chooses to proceed.
 */
export async function confirmRemainingRedactionLocations(args: {
  host: VellumViewerElement;
  props: ViewerShellProps;
  action: PendingRedactionExportKind;
  trigger: HTMLButtonElement;
  signal: AbortSignal;
  unchanged: () => boolean;
}): Promise<boolean> {
  const { host, props, action, trigger, signal, unchanged } = args;
  if (action === "xfdf") return true;
  const root = host.shadowRoot;
  if (!root) return true;
  const engine = host.getEngine();
  const locations = engine.getRemainingRedactionLocations();
  if (locations.length === 0) return true;
  const messages: VellumUiMessages = props.messages;
  const choice = await requestRemainingRedactionReview(root, {
    locations,
    messages,
    trigger,
    signal,
  });
  if (!unchanged()) return false;
  if (choice.type === "continue") return true;
  if (choice.type === "goto" && choice.location.pageIndex !== undefined) {
    engine.setCurrentPage(choice.location.pageIndex + 1);
    if (choice.selectRedact && !host.readOnly) {
      props.onSelectTool("redact");
    }
  }
  return false;
}
