import type { TemplateResult } from "lit";

export interface CustomHeaderItem {
  id: string;
  label: string;
  title?: string;
  order?: number;
  onClick: () => void;
}

export interface CustomPanelDefinition {
  id: string;
  title: string;
  render: () => TemplateResult | string;
}

/**
 * Modular UI customization registry modeled after WebViewer's element/header/panel
 * configuration API (`disabledElements`, custom header items, and custom side panels).
 */
export class UiCustomizationRegistry {
  private disabled = new Set<string>();
  private headerItems = new Map<string, CustomHeaderItem>();
  private panels = new Map<string, CustomPanelDefinition>();
  activeCustomPanelId: string | null = null;

  setDisabledElements(elements: readonly string[]): void {
    this.disabled = new Set(elements.map((e) => e.trim()).filter(Boolean));
  }

  isDisabled(elementId: string): boolean {
    return this.disabled.has(elementId);
  }

  getDisabledElements(): string[] {
    return [...this.disabled];
  }

  registerHeaderItem(item: CustomHeaderItem): void {
    this.headerItems.set(item.id, item);
  }

  unregisterHeaderItem(id: string): boolean {
    return this.headerItems.delete(id);
  }

  getHeaderItems(): CustomHeaderItem[] {
    return [...this.headerItems.values()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  registerCustomPanel(panel: CustomPanelDefinition): void {
    this.panels.set(panel.id, panel);
  }

  unregisterCustomPanel(id: string): boolean {
    if (this.activeCustomPanelId === id) this.activeCustomPanelId = null;
    return this.panels.delete(id);
  }

  getCustomPanels(): CustomPanelDefinition[] {
    return [...this.panels.values()];
  }

  getActivePanel(): CustomPanelDefinition | null {
    if (!this.activeCustomPanelId) return null;
    return this.panels.get(this.activeCustomPanelId) ?? null;
  }

  toggleCustomPanel(id: string): boolean {
    if (!this.panels.has(id)) return false;
    this.activeCustomPanelId = this.activeCustomPanelId === id ? null : id;
    return this.activeCustomPanelId === id;
  }
}
