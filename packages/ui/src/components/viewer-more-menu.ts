import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import type { AddWatermark } from "../controllers/watermarks.js";
import type { ViewerTheme } from "../vellum-viewer.js";
import { type IconName, icon } from "./icons.js";
import type { ToolItem } from "./side-panels.js";
import { openAddWatermark, renderAddWatermark } from "./watermark-dialog.js";

export interface ViewerMoreMenuProps {
  messages: VellumUiMessages;
  theme: ViewerTheme;
  readOnly?: boolean;
  /** Whether flattening is unavailable for the open document. */
  flattenDisabled: boolean;
  crossOriginIsolated: boolean;
  /** Whether a `disabledElements` id may be shown. */
  show: (id: string) => boolean;
  onOpenFileClick: () => void;
  onFlattenPdf: (trigger: HTMLButtonElement) => void;
  onThemeChange: (theme: ViewerTheme) => void;
  /** Left out when the open document cannot be annotated. */
  annotations?: AnnotationMenu;
  /** Buttons of the bar that move here when the bar is narrow. */
  overflow: OverflowItem[];
  /** How the page is shown, for a phone. */
  pageView?: OverflowItem[];
  tools?: ToolItem[];
}

export interface OverflowItem {
  action: string;
  icon: IconName;
  label: string;
  disabled: boolean;
  /** Set for a choice that is on or off. */
  pressed?: boolean;
  run: (opener: HTMLButtonElement) => void;
}

export type { ToolItem };

export interface AnnotationMenu {
  supported: boolean;
  canImport: boolean;
  canExport: boolean;
  document?: AnnotationEdits["document"];
  onAddWatermark: AddWatermark;
  onExportXfdf: (trigger: HTMLButtonElement) => void;
  onImportXfdfClick: () => void;
  onImportXfdfFile: (event: Event) => void;
}

const MENU_ID = "viewer-more-menu";
const GAP_PX = 6;
/** Height the menu should get before it opens upward instead. */
const COMFORTABLE_PX = 320;

function menuParts(target: EventTarget | null) {
  const wrapper = (target as HTMLElement).closest<HTMLElement>(".more-menu");
  const opener = wrapper?.querySelector<HTMLButtonElement>('[data-action="more"]');
  const menu = wrapper?.querySelector<HTMLElement>(`#${MENU_ID}`);
  return opener && menu ? { opener, menu } : null;
}

function onBeforeToggle(event: ToggleEvent): void {
  const parts = menuParts(event.currentTarget);
  if (!parts || event.newState !== "open") return;
  placeMenu(parts);
  followWindow(parts);
}

/** The menu is in the top layer, so it is placed by the button instead of by its parent. */
function placeMenu({ opener, menu }: { opener: HTMLElement; menu: HTMLElement }): void {
  const button = opener.getBoundingClientRect();
  const below = window.innerHeight - button.bottom - 2 * GAP_PX;
  const above = button.top - 2 * GAP_PX;
  const upward = below < COMFORTABLE_PX && above > below;
  menu.style.top = upward ? "auto" : `${button.bottom + GAP_PX}px`;
  menu.style.bottom = upward ? `${window.innerHeight - button.top + GAP_PX}px` : "auto";
  menu.style.right = `${Math.max(GAP_PX, window.innerWidth - button.right)}px`;
  menu.style.maxHeight = `${Math.max(0, upward ? above : below)}px`;
}

/** What ends following the window, for each open menu. */
const following = new WeakMap<HTMLElement, AbortController>();

/**
 * Another width of the bar closes the menu, another height of the window only moves it.
 * Removing the bar resizes it to 0, which ends this too.
 */
function followWindow(parts: { opener: HTMLElement; menu: HTMLElement }): void {
  const { menu } = parts;
  const bar = menu.closest(".toolbar");
  if (!bar) return;
  const width = bar.clientWidth;
  following.get(menu)?.abort();
  const end = new AbortController();
  following.set(menu, end);
  const observer = new ResizeObserver(() => {
    if (bar.clientWidth === width) return;
    end.abort();
    if (menu.matches(":popover-open")) menu.hidePopover();
  });
  observer.observe(bar);
  end.signal.addEventListener("abort", () => observer.disconnect());
  window.addEventListener("resize", () => placeMenu(parts), { signal: end.signal });
}

/**
 * Moving the viewer closes its menu without a toggle event, and the bar keeps its width,
 * so neither of the above notices it.
 */
export function stopFollowingWindow(root: ParentNode | null): void {
  const menu = root?.querySelector<HTMLElement>(`#${MENU_ID}`);
  if (menu) following.get(menu)?.abort();
}

/** Safari does not focus a clicked button, so the menu itself takes the keys, such as Escape. */
function onToggle(event: ToggleEvent): void {
  const menu = menuParts(event.currentTarget)?.menu;
  if (!menu) return;
  if (event.newState === "open") menu.focus();
  else following.get(menu)?.abort();
}

/** The browser does not return focus to an opener inside a shadow root by itself. */
function closeMenu({ opener, menu }: { opener: HTMLButtonElement; menu: HTMLElement }): void {
  menu.hidePopover();
  opener.focus({ preventScroll: true });
}

/** Escape closes only the menu, not also the search bar or a tool behind it. */
function closeOnEscape(event: KeyboardEvent): void {
  const parts = menuParts(event.currentTarget);
  if (event.key !== "Escape" || !parts?.menu.matches(":popover-open")) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu(parts);
}

/** Closes the menu first, so that a later dialog returns focus to a button that is shown. */
function choose(run: (opener: HTMLButtonElement) => void) {
  return (event: Event) => {
    const parts = menuParts(event.currentTarget);
    if (!parts) return;
    closeMenu(parts);
    run(parts.opener);
  };
}

function menuItem(
  action: string,
  name: IconName,
  label: string,
  disabled: boolean,
  run: (opener: HTMLButtonElement) => void,
  count?: number,
) {
  return html`<button
    type="button"
    class="menu-item"
    data-action=${action}
    ?disabled=${disabled}
    @click=${choose(run)}
  >${icon(name)}${label}${count ? html`<span class="menu-count">${count}</span>` : nothing}</button>`;
}

function renderThemes({ messages, theme, onThemeChange }: ViewerMoreMenuProps) {
  const label = messages.themeLabel ?? "";
  const themes = [
    ["light", messages.light],
    ["dark", messages.dark],
    ["high-contrast", messages.highContrast],
  ] as const;
  return html`
    <div class="menu-label" aria-hidden="true">${label}</div>
    <div class="segmented" role="group" aria-label=${label}>
      ${themes.map(
        ([value, text]) => html`<button
          type="button"
          data-theme-option=${value}
          aria-pressed=${theme === value ? "true" : "false"}
          @click=${() => onThemeChange(value)}
        >${text}</button>`,
      )}
    </div>
  `;
}

function renderPageView(items: OverflowItem[]) {
  return html`<div class="menu-view">
    ${items.map(
      (item) => html`<button
        type="button"
        class="menu-item"
        data-action=${`menu-${item.action}`}
        aria-pressed=${item.pressed === undefined ? nothing : item.pressed ? "true" : "false"}
        @click=${choose(item.run)}
      >${icon(item.icon)}${item.label}</button>`,
    )}
  </div>`;
}

function renderAnnotationItems(menu: AnnotationMenu, messages: VellumUiMessages) {
  return html`
    ${menuItem("add-watermark", "drop", messages.watermark, !menu.supported, openAddWatermark)}
    <div class="menu-label">${messages.xfdfFile ?? ""}</div>
    ${menuItem("import-xfdf", "importFile", messages.importXfdf, !menu.canImport, menu.onImportXfdfClick)}
    ${menuItem("export-xfdf", "exportFile", messages.exportXfdf, !menu.canExport, menu.onExportXfdf)}
  `;
}

const TOOL_ICONS = {
  layers: "layers",
  attachments: "attachment",
  measurements: "measure",
  diff: "compare",
  security: "lock",
  "hwp-edit": "edit",
} as const satisfies Record<ToolItem["tab"], IconName>;

function renderToolItems(tools: ToolItem[], messages: VellumUiMessages) {
  return html`
    <div class="menu-label">${messages.documentTools ?? messages.toolsHub}</div>
    <div class="menu-tools">
      ${tools.map(({ tab, label, count, open }) =>
        menuItem(`tool-${tab}`, TOOL_ICONS[tab], label, false, open, count),
      )}
    </div>
  `;
}

/** What people need now and then: the button at the end of the top bar and its menu. */
export function renderViewerMoreMenu(props: ViewerMoreMenuProps): TemplateResult {
  const { messages, show, readOnly, annotations } = props;
  const label = messages.moreActions ?? "";
  return html`
    <div class="more-menu" @keydown=${closeOnEscape}>
      <button
        type="button"
        class="icon-btn"
        data-action="more"
        popovertarget=${MENU_ID}
        title=${label}
        aria-label=${label}
      >${icon("more")}</button>
      <div
        id=${MENU_ID}
        class="menu-panel"
        part="more-menu"
        popover="auto"
        tabindex="-1"
        role="group"
        aria-label=${label}
        @beforetoggle=${onBeforeToggle}
        @toggle=${onToggle}
      >
        <div class="menu-overflow">
          ${props.overflow.map((item) => menuItem(`menu-${item.action}`, item.icon, item.label, item.disabled, item.run))}
        </div>
        ${show("openFile") ? menuItem("open-file", "file", messages.openFile, false, props.onOpenFileClick) : nothing}
        ${
          show("flatten") && !readOnly
            ? menuItem(
                "flatten-pdf",
                "flatten",
                messages.flattenPdf,
                props.flattenDisabled,
                props.onFlattenPdf,
              )
            : nothing
        }
        ${annotations ? renderAnnotationItems(annotations, messages) : nothing}
        ${props.tools?.length ? renderToolItems(props.tools, messages) : nothing}
        ${props.pageView?.length ? renderPageView(props.pageView) : nothing}
        ${show("theme") ? renderThemes(props) : nothing}
        <span class="badge ${props.crossOriginIsolated ? "ok" : ""}">
          SAB: ${props.crossOriginIsolated ? "ON" : "OFF"}
        </span>
      </div>
      ${annotations?.document ? renderAddWatermark(annotations.onAddWatermark, annotations.document, messages) : nothing}
      ${
        annotations
          ? html`<input id="xfdf-picker" type="file" accept=".xfdf,.xml" ?disabled=${!annotations.canImport}
              @change=${annotations.onImportXfdfFile} />`
          : nothing
      }
    </div>
  `;
}
