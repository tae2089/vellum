import "@vellum/ui/workspace";
import type { VellumLocale, VellumWorkspaceElement, ViewerTheme } from "@vellum/ui/workspace";
import { defineComponent, h, shallowRef } from "vue";
import { viewerAttributes, viewerProps } from "./viewer-options.js";

export interface VellumWorkspaceHandle {
  getElement(): VellumWorkspaceElement | null;
}

export const VellumWorkspace = defineComponent({
  name: "VellumWorkspace",
  props: {
    ...viewerProps,
    maskTitles: { type: Boolean, default: false },
    splitMode: { type: Boolean, default: false },
  },
  setup(props, { expose }) {
    const element = shallowRef<VellumWorkspaceElement | null>(null);
    expose({ getElement: () => element.value } satisfies VellumWorkspaceHandle);
    return () =>
      h("vellum-workspace", {
        ref: element,
        ...viewerAttributes(props),
        "mask-titles": props.maskTitles ? "" : undefined,
        "split-mode": props.splitMode ? "" : undefined,
      });
  },
});

export type VellumWorkspaceProps = InstanceType<typeof VellumWorkspace>["$props"];
export type { TrustedTypesPolicyLike } from "@vellum/ui/viewer";
export type { VellumLocale, VellumWorkspaceElement, ViewerTheme };
