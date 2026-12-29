import type { VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { ViewerTheme } from "../vellum-viewer.js";
import { type IconName, icon } from "./icons.js";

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
}

const MENU_ID = "viewer-more-menu";
const GAP_PX = 6;

function menuParts(target: EventTarget | null) {
  const wrapper = (target as HTMLElement).closest<HTMLElement>(".more-menu");
  const opener = wrapper?.querySelector<HTMLButtonElement>('[data-action="more"]');
  const menu = wrapper?.querySelector<HTMLElement>(`#${MENU_ID}`);
  return opener && menu ? { opener, menu } : null;
}

/** The menu is in the top layer, so it is placed by the button instead of by its parent. */
function placeMenu(event: ToggleEvent): void {
  const parts = menuParts(event.currentTarget);
  if (!parts || event.newState !== "open") return;
  const { opener, menu } = parts;
  const button = opener.getBoundingClientRect();
  const top = button.bottom + GAP_PX;
  menu.style.top = `${top}px`;
  menu.style.right = `${Math.max(GAP_PX, window.innerWidth - button.right)}px`;
  menu.style.maxHeight = `${Math.max(0, window.innerHeight - top - GAP_PX)}px`;
  window.addEventListener("resize", () => menu.isConnected && menu.hidePopover(), { once: true });
}

/** Safari does not focus a clicked button, so the menu itself takes the keys, such as Escape. */
function focusMenu(event: ToggleEvent): void {
  if (event.newState === "open") menuParts(event.currentTarget)?.menu.focus();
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
) {
  return html`<button
    type="button"
    class="menu-item"
    data-action=${action}
    ?disabled=${disabled}
    @click=${choose(run)}
  >${icon(name)}${label}</button>`;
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

/** What people need now and then: the button at the end of the top bar and its menu. */
export function renderViewerMoreMenu(props: ViewerMoreMenuProps): TemplateResult {
  const { messages, show, readOnly } = props;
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
        @beforetoggle=${placeMenu}
        @toggle=${focusMenu}
      >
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
        ${show("theme") ? renderThemes(props) : nothing}
        <span class="badge ${props.crossOriginIsolated ? "ok" : ""}">
          SAB: ${props.crossOriginIsolated ? "ON" : "OFF"}
        </span>
      </div>
    </div>
  `;
}
