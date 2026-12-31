import type { ReactiveController } from "lit";
import type { SaveFailureNotice } from "../components/save-failure-banner.js";
import { documentTools } from "../components/side-panels.js";
import type { ToolsHubTab, VellumToolsHubElement } from "../components/tools-hub-panel.js";
import type { ViewerShellProps } from "../components/viewer-shell.js";
import type { ViewMode } from "../components/viewer-toolbar.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { AnnotationTool } from "./annotation-tool.js";
import { clearSaveFailure, getSaveFailure } from "./save-failure.js";
import { shellAccess, viewerAccess } from "./viewer-permissions.js";
import { narrow, observeViewerWidth } from "./workspace-layout.js";

/** A panel that `runCommand()` can open. `comments` are beside the page for a PDF. */
export type ViewerPanel = "thumbnails" | "outline" | "comments" | ToolsHubTab;

/** What an app's own controls can ask of the viewer. Paging and zoom have their own methods. */
export type ViewerCommand =
  | { type: "fit"; to: "width" | "page" }
  | { type: "view-mode"; mode: ViewMode }
  | { type: "rotate" }
  /** An empty query clears the search. */
  | { type: "search"; query: string }
  | { type: "search-next" }
  | { type: "search-previous" }
  | { type: "annotate"; on: boolean }
  /** Also turns annotating on, except for `select`. */
  | { type: "tool"; tool: AnnotationTool }
  | { type: "panel"; panel: ViewerPanel; open: boolean }
  /** Saves like the default button, with the same questions before it. */
  | { type: "save" };

/** What an app needs to draw its own controls. */
export interface ViewerControlState {
  /** Starts at 1. It is 0 without a document. */
  page: number;
  pageCount: number;
  zoom: number;
  rotation: number;
  viewMode: ViewMode;
  annotating: boolean;
  tool: AnnotationTool;
  openPanels: ViewerPanel[];
  /** `current` starts at 1. It is 0 without a match. */
  search: { query: string; total: number; current: number; searching: boolean };
  /** The commands, tools and panels that the document and the limits allow now. */
  available: {
    commands: ViewerCommand["type"][];
    tools: AnnotationTool[];
    panels: ViewerPanel[];
  };
}

const TOOLS: AnnotationTool[] = [
  "select",
  "highlight",
  "underline",
  "strikeOut",
  "rectangle",
  "ink",
  "freeText",
  "note",
  "stamp",
  "signature",
  "redact",
];
const VIEW_MODES: ViewMode[] = ["continuous", "single", "facing"];

const latestProps = new WeakMap<VellumViewerElement, ViewerShellProps>();

/** Keeps the actions of the last render, which ask before they change or export the document. */
export function rememberShellProps(host: VellumViewerElement, props: ViewerShellProps) {
  latestProps.set(host, props);
  return props;
}

function focusedElement(host: VellumViewerElement): HTMLElement | null {
  let focused = host.ownerDocument.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused instanceof HTMLElement && focused !== host.ownerDocument.body ? focused : null;
}

/**
 * Stands in for the default Save button. The app may disable or redraw its own button while the
 * viewer asks a question, and that must not cancel the save.
 */
function saveTrigger(host: VellumViewerElement): HTMLButtonElement {
  const opener = focusedElement(host);
  return {
    disabled: false,
    get isConnected() {
      return host.isConnected;
    },
    matches: () => false,
    focus(options?: FocusOptions) {
      const target =
        opener?.isConnected && !opener.matches(":disabled")
          ? opener
          : host.shadowRoot?.querySelector<HTMLElement>(".viewport");
      target?.focus(options);
    },
  } as unknown as HTMLButtonElement;
}

/** The notice of a save that failed. Trying again repeats that save from its first question. */
export function saveFailureNotice(host: VellumViewerElement): SaveFailureNotice | undefined {
  const kind = getSaveFailure(host);
  if (!kind) return;
  // The pressed button goes away with the notice, so keep the keyboard in the document.
  const leave = () => host.shadowRoot?.querySelector<HTMLElement>(".viewport")?.focus();
  return {
    onRetry: () => {
      const props = latestProps.get(host);
      leave();
      if (kind === "flatten") props?.onFlattenPdf(saveTrigger(host));
      else props?.onSavePdf(saveTrigger(host));
    },
    onDismiss: () => {
      leave();
      clearSaveFailure(host);
    },
  };
}

type PanelPlace = "sidebar" | "comments" | "tool";

/** Runs the commands of an app's own controls and tells the app when their state changes. */
export class ViewerCommands implements ReactiveController {
  private hidden = false;
  private last = "";
  private widthObserver?: ResizeObserver;
  private readonly openers = new Map<PanelPlace, { element: HTMLElement; opened: boolean }>();
  private readonly refresh = () => this.host.requestUpdate();

  constructor(private readonly host: VellumViewerElement) {
    host.addController(this);
  }

  hostConnected(): void {
    this.host.addEventListener("vellum-tools-tab-change", this.refresh);
    this.host.addEventListener("vellum-tools-close", this.refresh);
    this.widthObserver = observeViewerWidth(this.host);
  }

  hostDisconnected(): void {
    this.host.removeEventListener("vellum-tools-tab-change", this.refresh);
    this.host.removeEventListener("vellum-tools-close", this.refresh);
    this.widthObserver?.disconnect();
  }

  hostUpdate(): void {
    const { host } = this;
    if (host.hideBars === this.hidden) return;
    this.hidden = host.hideBars;
    // The app decides which panels to open. The default screen gets its own start back.
    host.sidebarOpen = !this.hidden && !(host.viewerState?.document && narrow(host));
    host.annotations.commentsOpen = !this.hidden;
    if (!this.hidden) return;
    host.searchOpen = false;
    host.signaturePanelOpen = false;
    this.hub?.close();
  }

  hostUpdated(): void {
    const state = this.state();
    this.returnPanelFocus(state.openPanels);
    const text = JSON.stringify(state);
    if (text === this.last) return;
    this.last = text;
    this.host.dispatchEvent(
      new CustomEvent("control-state-change", { detail: state, bubbles: true, composed: true }),
    );
  }

  readonly state = (): ViewerControlState => {
    const { host } = this;
    const { viewerState, search, annotations } = host;
    const document = viewerState?.document;
    return {
      page: document ? (viewerState.currentPage ?? 1) : 0,
      pageCount: document?.pageCount ?? 0,
      zoom: viewerState?.zoom ?? 1,
      rotation: viewerState?.rotation ?? 0,
      viewMode: host.viewMode,
      annotating: annotations.annotating,
      tool: annotations.tool,
      openPanels: this.openPanels(),
      search: {
        query: search.query,
        total: search.total,
        current: search.activeIndex + 1,
        searching: search.searching,
      },
      available: {
        commands: this.commands(),
        tools: this.tools(),
        panels: this.panels(),
      },
    };
  };

  readonly run = (command: ViewerCommand): boolean => {
    const props = this.props;
    if (!props || !this.host.isConnected || !this.commands().includes(command.type)) return false;
    switch (command.type) {
      case "fit":
        if (command.to === "width") props.onFitWidth();
        else props.onFitPage();
        return true;
      case "view-mode":
        if (!VIEW_MODES.includes(command.mode)) return false;
        props.onViewModeChange(command.mode);
        return true;
      case "rotate":
        props.onRotate();
        return true;
      case "search":
        if (command.query) {
          props.onSearchQueryChange(command.query);
          props.onSearchSubmit();
        } else {
          props.search.clear();
          this.refresh();
        }
        return true;
      case "search-next":
        props.onSearchNext();
        return true;
      case "search-previous":
        props.onSearchPrev();
        return true;
      case "annotate":
        this.setAnnotating(props, command.on);
        return true;
      case "tool":
        if (!this.tools().includes(command.tool)) return false;
        if (command.tool !== "select") this.setAnnotating(props, true);
        props.onSelectTool(command.tool);
        return true;
      case "panel":
        return this.setPanel(props, command.panel, command.open);
      case "save":
        props.onSavePdf(saveTrigger(this.host));
        return true;
    }
  };

  private get props(): ViewerShellProps | undefined {
    const { host } = this;
    const props = latestProps.get(host);
    // A limit applies at once, also before the next render.
    return (
      props && {
        ...props,
        ...viewerAccess(host),
        viewerState: host.viewerState,
        disabledElements: host.disabledElements,
      }
    );
  }

  private get hub() {
    return this.host.shadowRoot?.querySelector<VellumToolsHubElement>("vellum-tools-hub") ?? null;
  }

  private get isPdf(): boolean {
    return this.host.viewerState?.document?.mimeType === "application/pdf";
  }

  private allows(id: string): boolean {
    return !this.host.disabledElements?.includes(id);
  }

  private commands(): ViewerCommand["type"][] {
    if (!this.host.viewerState?.document) return [];
    const commands: ViewerCommand["type"][] = ["fit"];
    if (this.allows("viewMode")) commands.push("view-mode");
    if (this.allows("rotate")) commands.push("rotate");
    if (this.allows("search")) {
      commands.push("search");
      if (this.host.search.total) commands.push("search-next", "search-previous");
    }
    if (this.isPdf && this.allows("annotations")) commands.push("annotate");
    if (this.tools().length) commands.push("tool");
    if (this.panels().length) commands.push("panel");
    if (this.isPdf && this.allows("save")) commands.push("save");
    return commands;
  }

  private tools(): AnnotationTool[] {
    const props = this.props;
    if (!props || !this.allows("annotations")) return [];
    const { annotationsSupported, redactDisabled } = shellAccess(props);
    if (!annotationsSupported) return [];
    return redactDisabled ? TOOLS.filter((tool) => tool !== "redact") : [...TOOLS];
  }

  private panels(): ViewerPanel[] {
    const props = this.props;
    if (!props?.viewerState?.document) return [];
    const panels: ViewerPanel[] = this.allows("sidebar") ? ["thumbnails", "outline"] : [];
    if (this.allows(this.isPdf ? "annotations" : "sidebar")) panels.push("comments");
    if (this.allows("tools")) panels.push(...documentTools(props).map(({ tab }) => tab));
    return panels;
  }

  private openPanels(): ViewerPanel[] {
    const { host, hub } = this;
    const { annotating, commentsOpen } = host.annotations;
    const open: ViewerPanel[] = [];
    if (host.sidebarOpen) open.push(host.sidebarTab);
    // A tool or the signature details cover the comments.
    const covered = hub?.open || (host.signaturePanelOpen && host.signatureReport);
    if (this.isPdf && annotating && commentsOpen && !covered) open.push("comments");
    if (hub?.open) open.push(hub.activeTab);
    const panels = this.panels();
    return open.filter((panel) => panels.includes(panel));
  }

  private setAnnotating(props: ViewerShellProps, on: boolean): void {
    if (props.annotations.annotating === on) return;
    props.annotations.setAnnotating(on);
    this.refresh();
  }

  private setPanel(props: ViewerShellProps, panel: ViewerPanel, open: boolean): boolean {
    if (!this.panels().includes(panel)) return false;
    const beside = panel === "comments" && this.isPdf;
    if (beside && !open) {
      // Also when a tool covers them, so they stay away when the tool closes.
      props.onCommentsOpenChange(false);
      return true;
    }
    if (this.openPanels().includes(panel) === open) return true;
    const element = open ? focusedElement(this.host) : null;
    if (element) this.openers.set(this.placeOf(panel), { element, opened: false });
    if (beside) {
      this.setAnnotating(props, true);
      // These share one place beside the page.
      this.hub?.close();
      props.onCloseSignaturePanel();
      props.onCommentsOpenChange(true);
    } else if (panel === "thumbnails" || panel === "outline" || panel === "comments") {
      if (open) props.onSelectSidebarTab(panel);
      if (this.host.sidebarOpen !== open) props.onToggleSidebar();
    } else if (open) {
      props.onCloseSignaturePanel();
      this.hub?.openTool(panel);
    } else {
      this.hub?.close();
    }
    return true;
  }

  private placeOf(panel: ViewerPanel): PanelPlace {
    if (panel === "thumbnails" || panel === "outline") return "sidebar";
    if (panel === "comments") return this.isPdf ? "comments" : "sidebar";
    return "tool";
  }

  /** The default bars have a button to return to. Without them, use what opened the panel. */
  private returnPanelFocus(openPanels: ViewerPanel[]): void {
    const places = openPanels.map((panel) => this.placeOf(panel));
    for (const [place, opener] of this.openers) {
      if (places.includes(place)) opener.opened = true;
      else if (opener.opened) {
        this.openers.delete(place);
        void this.focusIfLost(opener.element);
      }
    }
  }

  private async focusIfLost(element: HTMLElement): Promise<void> {
    await this.host.updateComplete;
    await this.hub?.updateComplete;
    const focused = focusedElement(this.host);
    if (element.isConnected && (!focused || focused === this.host)) element.focus();
  }
}
