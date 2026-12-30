import { VellumViewer, type VellumViewerHandle, type VellumViewerProps } from "@vellum-sdk/react";
import { createElement, createRef, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

function Fixture({
  options,
  rendered,
  api,
}: {
  api: ReturnType<typeof createRef<VellumViewerHandle>>;
  options: VellumViewerProps;
  rendered: () => void;
}) {
  // The wrapper's File effect runs before this parent effect.
  useEffect(rendered, [rendered]);
  return createElement(VellumViewer, { ...options, ref: api });
}

export async function mountViewer(options: VellumViewerProps) {
  const demo = document.getElementById("root");
  if (!demo) throw new Error("Missing React demo root");
  // The default demo already owns its React root.
  const container = document.createElement("div");
  container.id = demo.id;
  demo.replaceWith(container);
  const api = createRef<VellumViewerHandle>();
  const root = createRoot(container);

  async function update(next: VellumViewerProps) {
    await new Promise<void>((rendered) => {
      const fixture = createElement(Fixture, { api, options: next, rendered });
      root.render(createElement(StrictMode, null, fixture));
    });
    const viewer = container.querySelector("vellum-viewer");
    if (!viewer) throw new Error("React did not mount the viewer");
    await viewer.updateComplete;
  }

  await update(options);
  return { getHandle: () => api.current, update, unmount: () => root.unmount() };
}
