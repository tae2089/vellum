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
export const legacyReact: ReactProps = legacy;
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
// @ts-expect-error React does not yet expose maxCachedPages.
export type ReactCache = ReactProps["maxCachedPages"];
// @ts-expect-error Vue does not yet expose maxCachedPages.
export type VueCache = VueProps["maxCachedPages"];
// @ts-expect-error React currently extracts the numeric page.
export const futureReact: ReactProps = desired;
// @ts-expect-error Vue currently extracts the numeric page.
export const futureVue: VueProps = desired;
export function missingOptions(viewer: VellumViewerHandle, file: File) {
  // @ts-expect-error React currently drops the load options.
  return viewer.loadDocument(file, {});
}
