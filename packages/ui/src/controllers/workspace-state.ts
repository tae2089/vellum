export interface WorkspaceTab {
  id: string;
  title: string;
  src: string;
}

const NAMED_OFFICE_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/x-hwp",
  "application/haansofthwp",
  "application/haansofthwpx",
  "application/vnd.hancom.hwp",
  "application/vnd.hancom.hwpx",
]);

export class WorkspaceState {
  tabs: WorkspaceTab[] = [];
  activeTabId = "";
  secondaryTabId = "";
  splitMode = false;
  private seq = 1;
  private readonly automaticTitles = new WeakMap<WorkspaceTab, string>();

  updateFileTitle(source: unknown, id = this.activeTabId, mimeType?: string): boolean {
    const tab = this.getTab(id);
    if (!tab || typeof File === "undefined" || !(source instanceof File)) return false;
    const fallback = this.automaticTitles.get(tab);
    if (!fallback) return false;
    const [mediaType = ""] = (mimeType || source.type).split(";", 1);
    const resolvedMime = mediaType.trim().toLowerCase();
    const isOfficeOrHwp =
      resolvedMime && resolvedMime !== "application/octet-stream"
        ? NAMED_OFFICE_MIMES.has(resolvedMime)
        : /\.(docx|xlsx|pptx|hwp|hwpx)$/i.test(source.name);
    const title = isOfficeOrHwp ? source.name : fallback;
    if (title === tab.title) return false;
    tab.title = title;
    return true;
  }

  constructor(initialTabs?: WorkspaceTab[]) {
    if (initialTabs && initialTabs.length > 0) {
      this.tabs = initialTabs.map((t) => ({ ...t }));
      this.activeTabId = this.tabs[0]?.id ?? "";
      this.secondaryTabId = this.tabs[1]?.id ?? this.activeTabId;
      let maxNum = 0;
      for (const tab of this.tabs) {
        const match = /^tab-(\d+)$/.exec(tab.id);
        if (match?.[1]) maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
      }
      this.seq = Math.max(this.tabs.length, maxNum) + 1;
    } else {
      const first = this.createTab("Document 1", "");
      this.automaticTitles.set(first, first.title);
      this.tabs = [first];
      this.activeTabId = first.id;
      this.secondaryTabId = first.id;
    }
  }

  private createTab(title?: string, src = ""): WorkspaceTab {
    let n = this.seq++;
    while (this.tabs.some((t) => t.id === `tab-${n}`)) {
      n = this.seq++;
    }
    return {
      id: `tab-${n}`,
      title: title?.trim() || `Document ${n}`,
      src,
    };
  }

  /** Keep ids unique across account changes so an old handle cannot select a new tab. */
  reset(): void {
    const blank = this.createTab("Document 1");
    this.automaticTitles.set(blank, blank.title);
    this.tabs = [blank];
    this.activeTabId = blank.id;
    this.secondaryTabId = blank.id;
    this.splitMode = false;
  }

  addTab(title?: string, src = ""): WorkspaceTab {
    const tab = this.createTab(title, src);
    if (!title?.trim()) this.automaticTitles.set(tab, tab.title);
    this.tabs = [...this.tabs, tab];
    this.activeTabId = tab.id;
    if (!this.secondaryTabId || (!this.splitMode && this.tabs.length === 2)) {
      this.secondaryTabId = tab.id;
    }
    return tab;
  }

  /** Append an independent edit without taking focus away from either pane. */
  addCopy(title?: string): WorkspaceTab {
    const tab = this.createTab(title);
    if (!title) this.automaticTitles.set(tab, tab.title);
    this.tabs = [...this.tabs, tab];
    return tab;
  }

  selectTab(id: string): boolean {
    if (!this.tabs.some((t) => t.id === id)) return false;
    this.activeTabId = id;
    return true;
  }

  selectSecondaryTab(id: string): boolean {
    if (!this.tabs.some((t) => t.id === id)) return false;
    this.secondaryTabId = id;
    return true;
  }

  closeTab(id: string): boolean {
    if (this.tabs.length <= 1) return false;
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const next = this.tabs.filter((t) => t.id !== id);
    this.tabs = next;
    if (this.activeTabId === id) {
      this.activeTabId = (next[Math.min(idx, next.length - 1)] ?? next[0])?.id ?? "";
    }
    if (this.secondaryTabId === id) {
      this.secondaryTabId = (next[0] ?? next[next.length - 1])?.id ?? this.activeTabId;
    }
    return true;
  }

  setSplitMode(enabled: boolean): boolean {
    this.splitMode = enabled;
    if (enabled && (!this.secondaryTabId || !this.getTab(this.secondaryTabId))) {
      this.secondaryTabId = this.tabs[1]?.id ?? this.activeTabId;
    }
    return this.splitMode;
  }

  toggleSplitView(): boolean {
    return this.setSplitMode(!this.splitMode);
  }

  getTab(id: string): WorkspaceTab | undefined {
    return this.tabs.find((t) => t.id === id);
  }
}
