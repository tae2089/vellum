import {
  VellumWorkspace,
  type VellumWorkspaceHandle,
  type VellumWorkspaceProps,
} from "@vellum-sdk/vue/workspace";
import { createApp, h, nextTick, shallowRef } from "vue";

export async function mountWorkspace(options: VellumWorkspaceProps) {
  const demo = document.getElementById("app");
  if (!demo) throw new Error("Missing Vue demo root");
  const container = document.createElement("div");
  container.id = demo.id;
  demo.replaceWith(container);
  const props = shallowRef(options);
  const ref = shallowRef<VellumWorkspaceHandle | null>(null);
  const app = createApp({ render: () => h(VellumWorkspace, { ...props.value, ref }) });
  app.mount(container);

  async function rendered() {
    await nextTick();
    const workspace = ref.value?.getElement();
    if (!workspace || workspace !== container.querySelector("vellum-workspace"))
      throw new Error("Vue workspace ref did not resolve to the mounted element");
    await workspace.updateComplete;
    await Promise.all([
      workspace.getViewerElement("primary")?.updateComplete,
      workspace.getViewerElement("secondary")?.updateComplete,
    ]);
  }
  async function update(next: VellumWorkspaceProps) {
    props.value = next;
    await rendered();
  }

  await rendered();
  return { getHandle: () => ref.value, update, unmount: () => app.unmount() };
}
