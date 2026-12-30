import { VellumViewer, type VellumViewerHandle } from "@vellum-sdk/vue";
import { createApp, h, nextTick, shallowRef } from "vue";

type ViewerProps = InstanceType<typeof VellumViewer>["$props"];

export async function mountViewer(options: ViewerProps) {
  const demo = document.getElementById("app");
  if (!demo) throw new Error("Missing Vue demo root");
  const container = document.createElement("div");
  container.id = demo.id;
  demo.replaceWith(container);

  // Preserve the identity of File and URL objects passed to the wrapper.
  const api = shallowRef<VellumViewerHandle | null>(null);
  const props = shallowRef(options);
  const app = createApp({ render: () => h(VellumViewer, { ...props.value, ref: api }) });
  app.mount(container);

  async function rendered() {
    await nextTick();
    const viewer = container.querySelector("vellum-viewer");
    if (!viewer) throw new Error("Vue did not mount the viewer");
    await viewer.updateComplete;
  }
  async function update(next: ViewerProps) {
    props.value = next;
    await rendered();
  }

  await rendered();
  return { getHandle: () => api.value, update, unmount: () => app.unmount() };
}
