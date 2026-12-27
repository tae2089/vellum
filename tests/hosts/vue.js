import { createApp, h, nextTick, shallowRef, version } from "vue";
export function start(Component) {
  const props = shallowRef({});
  const ref = shallowRef(null);
  const events = [];
  const record = (e) => events.push(e);
  const viewer = Component.name === "VellumViewer";
  const callbacks = viewer
    ? { onPageChange: record, onExternalLink: (e) => e.preventDefault() }
    : { onError: record };
  const app = createApp({ render: () => h(Component, { ref, ...callbacks, ...props.value }) });
  app.mount("main");
  window.fixture = {
    version,
    getHandle: () => ref.value,
    update: (next) => {
      props.value = next;
      return nextTick();
    },
    events,
    unmount: () => app.unmount(),
  };
}
