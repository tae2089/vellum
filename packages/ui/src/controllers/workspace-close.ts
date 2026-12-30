import { getMessages } from "@vellum-sdk/core";
import { requestActionConfirmation } from "../components/action-confirmation.js";
import type { WorkspaceApi } from "../generated/workspace-api.js";
import { downloadState } from "./document-io.js";
import type { WorkspacePane } from "./workspace-pane.js";
import type { WorkspaceTab } from "./workspace-state.js";
import type { WorkspaceTabSnapshot } from "./workspace-tab-snapshot.js";

type Sources = Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>;

// The synchronous public closeTab method is also used for explicit host discards.
// Only the user-facing close control needs to request a decision.
export async function closeFromButton(
  host: WorkspaceApi,
  tab: WorkspaceTab,
  trigger: HTMLElement,
  sources: Sources,
  primary: WorkspacePane,
  secondary: WorkspacePane,
  signal: AbortSignal,
) {
  const root = host.shadowRoot;
  if (!root) return;
  const id = tab.id;
  const stored = sources.get(id);
  const snapshot = await stored;
  const active = host.getActiveTabId(),
    side = host.splitMode ? host.getSecondaryTabId() : null;
  const current = () =>
    !signal.aborted &&
    trigger.isConnected &&
    sources.get(id) === stored &&
    active === host.getActiveTabId() &&
    side === (host.splitMode ? host.getSecondaryTabId() : null);
  if (!current() || snapshot?.incomplete) return;
  const live = liveCopies(host, id, primary, secondary);
  if (!live) return;
  const ui = getMessages(host.locale).ui;
  // A secondary can stay visible after a divergent primary has left the tab.
  // Only that conflict makes the stored revision independent of the live one.
  const hiddenPrimary = active !== id && side === id && secondary.hasNewerPrimary(id);
  const { unsaved, saveViewer, message, apply } = closeOptions(live, snapshot, hiddenPrimary, ui);
  if (!unsaved) {
    host.closeTab(id);
    return;
  }
  const answer = await requestActionConfirmation(root, {
    trigger,
    signal,
    title: `${ui.workspaceCloseTab} ${host.getDisplayTitle(tab)}`,
    message,
    action: ui.discardTab,
    cancel: ui.cancel,
    escapeHint: ui.a11yDialogEscapeHint,
    apply,
  });
  if (!current() || !live.every((copy) => copy.valid())) return;
  if (answer === true) host.closeTab(id);
  // Keep the tab open even if the download fails or another copy still needs saving.
  if (answer === "apply") {
    if (saveViewer) void saveViewer.runCommand?.({ type: "save" });
    else host.selectTab(id);
  }
}

function closeOptions(
  live: NonNullable<ReturnType<typeof liveCopies>>,
  snapshot: WorkspaceTabSnapshot | undefined,
  hiddenPrimary: boolean,
  ui: ReturnType<typeof getMessages>["ui"],
) {
  const dirty = live.filter((copy) => copy.download.unsaved);
  const storedDirty =
    (!live.length || hiddenPrimary) && (snapshot?.download?.unsaved ?? snapshot?.modified);
  const distinct =
    (live.length === 2 && live[0]?.download !== live[1]?.download) ||
    (hiddenPrimary && live.length === 1 && live[0]?.download !== snapshot?.download);
  const unsaved = dirty.length > 0 || storedDirty;
  const candidate = dirty[0]?.viewer;
  const canSave = Boolean(candidate?.getControlState?.().available.commands.includes("save"));
  const saveViewer = canSave ? candidate : undefined;
  const pane = dirty[0]?.name === "secondary" ? ui.workspaceSecondary : ui.workspacePrimary;
  const target = distinct ? ` (${pane})` : "";
  return {
    unsaved,
    saveViewer,
    message:
      distinct && dirty.length + Number(!!storedDirty) === 2 ? ui.unsavedBothPanes : ui.unsavedTab,
    apply: saveViewer ? ui.savePdf + target : storedDirty ? ui.reviewTab : undefined,
  };
}

function liveCopies(
  host: WorkspaceApi,
  id: string,
  primary: WorkspacePane,
  secondary: WorkspacePane,
) {
  const active = host.getActiveTabId(),
    side = host.splitMode ? host.getSecondaryTabId() : null;
  const live = [];
  for (const [target, pane, name] of [
    [active, primary, "primary"],
    [side, secondary, "secondary"],
  ] as const) {
    if (target !== id) continue;
    const viewer = host.getViewerElement(name);
    if (!viewer) return;
    const engine = viewer.getEngine();
    const state = engine.getState();
    if (state.loading || viewer.isRestoringSnapshot() || engine.getPendingEdits()) return;
    if (!state.loaded) continue;
    if (!pane.owns(viewer, id)) return;
    const revision = engine.getEditRevision(),
      epoch = viewer.getLoadEpoch();
    live.push({
      viewer,
      name,
      download: downloadState(engine),
      valid: () =>
        viewer.isConnected &&
        viewer.getLoadEpoch() === epoch &&
        viewer.getEngine() === engine &&
        !engine.getPendingEdits() &&
        engine.getEditRevision() === revision,
    });
  }
  return live;
}
