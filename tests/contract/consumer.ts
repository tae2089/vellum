// Consumer expectations are deliberately independent of the generator.
import type {
  VellumViewerProps as ReactProps,
  VellumViewerHandle,
} from "../../packages/react/dist/index.js";
import type { VellumWorkspaceHandle as ReactWorkspace } from "../../packages/react/dist/workspace.js";
import type { VellumViewerElement } from "../../packages/ui/dist/viewer.js";
import type { VellumViewer as VueViewer } from "../../packages/vue/dist/index.js";
import type { VellumWorkspaceHandle as VueWorkspace } from "../../packages/vue/dist/workspace.js";

type VueProps = InstanceType<typeof VueViewer>["$props"];
const legacy = {
  src: new Uint8Array([1]),
  onPageChange: (page: number) => page.toFixed(),
};
// @ts-expect-error Page change receives the native event.
export const legacyReact: ReactProps = legacy;
// @ts-expect-error Page change receives the native event.
export const legacyVue: VueProps = legacy;
export function legacyMethods(viewer: VellumViewerHandle, ws: ReactWorkspace | VueWorkspace) {
  viewer.goToPage(2);
  return ws.getElement()?.getTabs();
}
export const desired = {
  maxCachedPages: 12,
  onPageChange: (event: CustomEvent<{ page: number }>) => event.detail.page.toFixed(),
  onExternalLink: (event: CustomEvent<{ uri: string; pageIndex: number }>) =>
    event.preventDefault(),
};
export function elementMethods(el: VellumViewerElement, file: File) {
  el.maxCachedPages = desired.maxCachedPages;
  return el.loadDocument(file, {});
}
// Each missing capability must be made positive as its target migrates.
export type ReactCache = ReactProps["maxCachedPages"];
export type VueCache = VueProps["maxCachedPages"];
export const futureReact: ReactProps = desired;
export const futureVue: VueProps = desired;
export function missingOptions(viewer: VellumViewerHandle, file: File) {
  return viewer.loadDocument(file, {});
}

export function sharedMethods(
  viewer: InstanceType<typeof VueViewer> | VellumViewerHandle,
  file: File,
) {
  const api: VellumViewerHandle = viewer;
  api.getEngine();
  api.getLastLoadedSource();
  api.setZoomAnchored(2, { x: 10, y: 20 });
  return api.loadDocument(file, {});
}
