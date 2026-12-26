import "@vellum/ui/workspace";
import type { VellumWorkspaceElement } from "@vellum/ui/workspace";
import React, { useImperativeHandle, useLayoutEffect, useRef } from "react";
import { type ViewerOptions, viewerAttributes } from "./viewer-options.js";

export interface VellumWorkspaceProps extends ViewerOptions {
  maskTitles?: boolean;
  splitMode?: boolean;
}

export interface VellumWorkspaceHandle {
  getElement(): VellumWorkspaceElement | null;
}

export const VellumWorkspace = React.forwardRef<VellumWorkspaceHandle, VellumWorkspaceProps>(
  function VellumWorkspace(props, ref) {
    const element = useRef<VellumWorkspaceElement | null>(null);
    useLayoutEffect(() => {
      if (element.current) element.current.trustedTypesPolicy = props.trustedTypesPolicy;
    }, [props.trustedTypesPolicy]);
    useImperativeHandle(ref, () => ({ getElement: () => element.current }), []);

    return React.createElement("vellum-workspace", {
      ref: element,
      ...viewerAttributes(props),
      "mask-titles": props.maskTitles ? "" : undefined,
      "split-mode": props.splitMode ? "" : undefined,
    });
  },
);

export type { TrustedTypesPolicyLike } from "@vellum/ui/viewer";
export type { VellumLocale, VellumWorkspaceElement, ViewerTheme } from "@vellum/ui/workspace";
