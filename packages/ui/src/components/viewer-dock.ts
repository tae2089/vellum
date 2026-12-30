import type { VellumUiMessages, ViewerState } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { type IconName, icon } from "./icons.js";
import type { OverflowItem } from "./viewer-more-menu.js";
import type { ViewMode } from "./viewer-toolbar.js";

export interface ViewerDockProps {
  viewerState: ViewerState;
  messages: VellumUiMessages;
  viewMode: ViewMode;
  /** Whether a `disabledElements` id may be shown. */
  show: (id: string) => boolean;
  onGoToPage: (pageNumber: number) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onRotate: () => void;
}

function dockButton(
  name: IconName,
  label: string,
  disabled: boolean,
  press: () => void,
  extra = "",
) {
  return html`<button
    type="button"
    class="icon-btn ${extra}"
    title=${label}
    aria-label=${label}
    ?disabled=${disabled}
    @click=${press}
  >${icon(name)}</button>`;
}

function renderPageNavigation(props: ViewerDockProps) {
  const { viewerState, messages } = props;
  const pageCount = viewerState.document?.pageCount ?? 0;
  const currentPage = viewerState.currentPage ?? 1;
  const commit = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const requestedPage = input.valueAsNumber;
    // Lit skips the value binding when an invalid or clamped value leaves the page unchanged.
    input.value = String(currentPage);
    if (Number.isInteger(requestedPage) && requestedPage !== currentPage) {
      props.onGoToPage(requestedPage);
    }
  };
  return html`
    ${dockButton("previous", messages.prev, currentPage <= 1, () => props.onGoToPage(currentPage - 1))}
    <input
      class="page-input"
      type="number"
      min="1"
      max=${pageCount || 1}
      .value=${String(currentPage)}
      aria-label=${messages.page}
      @change=${commit}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        commit(e);
      }}
    />
    <span class="dock-total">/ ${pageCount}</span>
    ${dockButton("next", messages.next, currentPage >= pageCount, () => props.onGoToPage(currentPage + 1))}
  `;
}

function renderViewModes({ messages, viewMode, onViewModeChange }: ViewerDockProps) {
  const modes = [
    ["continuous", messages.viewContinuous],
    ["single", messages.viewSingle],
    ["facing", messages.viewFacing],
  ] as const;
  return html`
    <div class="dock-group" role="group" aria-label=${messages.viewModeLabel} data-action="view-mode">
      ${modes.map(
        ([mode, label]) => html`<button
          type="button"
          class="icon-btn"
          data-view-mode=${mode}
          title=${label}
          aria-label=${label}
          aria-pressed=${viewMode === mode ? "true" : "false"}
          @click=${() => onViewModeChange(mode)}
        >${icon(mode)}</button>`,
      )}
    </div>
    <span class="dock-divider dock-extra"></span>
  `;
}

/** What the page bar leaves to the More menu on a phone, where it has room for one row. */
export function pageViewItems(props: ViewerDockProps): OverflowItem[] {
  const { messages, show, viewMode } = props;
  if (!props.viewerState?.document) return [];
  const item = (name: IconName, label: string, run: () => void, pressed?: boolean) => ({
    action: `view-${name}`,
    icon: name,
    label,
    disabled: false,
    pressed,
    run,
  });
  const mode = (name: ViewMode, label: string) =>
    item(name, label, () => props.onViewModeChange(name), viewMode === name);
  return [
    ...(show("viewMode")
      ? [
          mode("continuous", messages.viewContinuous),
          mode("single", messages.viewSingle),
          mode("facing", messages.viewFacing),
        ]
      : []),
    item("fitWidth", messages.fitWidth, props.onFitWidth),
    item("fitPage", messages.fitPage, props.onFitPage),
    ...(show("rotate") ? [item("rotate", messages.rotate, props.onRotate)] : []),
  ];
}

/** The bar that floats over the page: where the reader is, and how the page is shown. */
export function renderViewerDock(props: ViewerDockProps): TemplateResult | typeof nothing {
  const { viewerState, messages, show } = props;
  if (!viewerState?.document) return nothing;
  const zoom = viewerState.zoom ?? 1;
  return html`
    <div class="viewer-dock" part="page-bar" role="toolbar" aria-label=${messages.pageBarLabel ?? messages.page}>
      ${renderPageNavigation(props)}
      <span class="dock-divider"></span>
      ${dockButton("minus", messages.zoomOut, zoom <= 0.25, () => props.onZoomChange(-0.25))}
      <span class="dock-zoom">${Math.round(zoom * 100)}%</span>
      ${dockButton("plus", messages.zoomIn, zoom >= 4, () => props.onZoomChange(0.25))}
      ${dockButton("fitWidth", messages.fitWidth, false, props.onFitWidth, "dock-extra")}
      <button
        type="button"
        class="icon-btn dock-extra"
        data-action="fit-page"
        title=${messages.fitPage}
        aria-label=${messages.fitPage}
        @click=${props.onFitPage}
      >${icon("fitPage")}</button>
      <span class="dock-divider dock-extra"></span>
      ${show("viewMode") ? renderViewModes(props) : nothing}
      ${show("rotate") ? dockButton("rotate", messages.rotate, false, props.onRotate, "dock-extra") : nothing}
    </div>
  `;
}
