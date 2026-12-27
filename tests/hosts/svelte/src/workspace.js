import { flushSync, mount, unmount } from "svelte";
import Host from "../dist/workspace.js";

const events = [];
const app = mount(Host, { target: document.body, props: { events } });
flushSync();
window.fixture = {
  events,
  getHandle: app.getHandle,
  update: (props) => flushSync(() => app.update(props)),
  unmount: () => unmount(app),
};
