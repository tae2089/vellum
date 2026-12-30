import {
  VellumWorkspace,
  type VellumWorkspaceHandle,
  type VellumWorkspaceProps,
} from "@vellum-sdk/react/workspace";
import { createElement, createRef, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

export async function mountWorkspace(options: VellumWorkspaceProps) {
  const demo = document.getElementById("root");
  if (!demo) throw new Error("Missing React demo root");
  const container = document.createElement("div");
  container.id = demo.id;
  demo.replaceWith(container);
  const root = createRoot(container);
  const ref = createRef<VellumWorkspaceHandle>();

  async function update(next: VellumWorkspaceProps) {
    flushSync(() => {
      const component = createElement(VellumWorkspace, { ...next, ref });
      root.render(createElement(StrictMode, null, component));
    });
    const workspace = ref.current?.getElement();
    if (!workspace || workspace !== container.querySelector("vellum-workspace"))
      throw new Error("React workspace ref did not resolve to the mounted element");
    await workspace.updateComplete;
    await Promise.all([
      workspace.getViewerElement("primary")?.updateComplete,
      workspace.getViewerElement("secondary")?.updateComplete,
    ]);
  }

  await update(options);
  return { getHandle: () => ref.current, update, unmount: () => root.unmount() };
}
