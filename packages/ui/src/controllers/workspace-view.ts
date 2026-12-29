import type { VellumToolsHubElement } from "../components/tools-hub-panel.js";
import type { VellumViewerElement, ViewerTheme } from "../vellum-viewer.js";

function hub(viewer: VellumViewerElement) {
  return viewer.shadowRoot?.querySelector<VellumToolsHubElement>("vellum-tools-hub");
}

// Keep only search inputs, never extracted text, geometry or sensitive tool form fields.
export function captureView(viewer: VellumViewerElement) {
  const search = viewer.search;
  if (!search) return;
  const tools = hub(viewer);
  return {
    sidebarTab: viewer.sidebarTab,
    sidebarOpen: viewer.sidebarOpen,
    annotating: viewer.annotations.annotating,
    commentsOpen: viewer.annotations.commentsOpen,
    searchOpen: viewer.searchOpen,
    theme: viewer.theme,
    mode: viewer.viewMode,
    toolsOpen: tools?.open,
    toolsTab: tools?.activeTab,
    query: search.query,
    active: search.activeIndex,
    searched: search.hasSearched || search.searching,
    wholeWord: search.wholeWord,
    regex: search.regex,
  };
}

export function resetView(viewer: VellumViewerElement, theme: ViewerTheme) {
  if (!viewer.search) return;
  viewer.getEngine().setZoom(1);
  viewer.theme = theme;
  viewer.sidebarOpen = true;
  viewer.sidebarTab = "thumbnails";
  viewer.searchOpen = viewer.search.regex = viewer.search.wholeWord = false;
  viewer.viewMode = "continuous";
  viewer.annotations.setAnnotating(false);
  viewer.annotations.commentsOpen = true;
  viewer.requestUpdate();
  const tools = hub(viewer);
  if (tools) {
    tools.open = false;
    tools.activeTab = "layers";
  }
}

export function restoreView(viewer: VellumViewerElement, state: ReturnType<typeof captureView>) {
  if (!state) return;
  viewer.theme = state.theme;
  viewer.sidebarOpen = state.sidebarOpen;
  viewer.sidebarTab = state.sidebarTab;
  viewer.viewMode = state.mode;
  viewer.annotations.setAnnotating(state.annotating);
  viewer.annotations.commentsOpen = state.commentsOpen;
  viewer.requestUpdate();
  viewer.searchOpen = state.searchOpen;
  const tools = hub(viewer);
  if (tools && state.toolsTab) {
    tools.activeTab = state.toolsTab;
    tools.open = !!state.toolsOpen;
  }
  const search = viewer.search;
  search.regex = state.regex;
  search.wholeWord = state.wholeWord;
  search.setQuery(state.query);
  if (!state.searched || !state.query) return;
  // execute guards stale results by epoch. Keep the user's last page even
  // when they scrolled away from the selected hit before changing tabs.
  void search.execute(
    viewer.getEngine(),
    () => viewer.requestUpdate(),
    () => {
      if (search.total) search.activeIndex = Math.min(Math.max(0, state.active), search.total - 1);
      viewer.requestUpdate();
    },
  );
}
