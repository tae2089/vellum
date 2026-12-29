import type { LitElement, ReactiveController } from "lit";

// A fixed drawer escapes toolbar overflow, but must still follow its own pane.
export class ToolsDrawer implements ReactiveController {
  private body?: HTMLElement;
  private observer?: ResizeObserver;

  constructor(private host: LitElement & { open: boolean; docked: boolean }) {
    host.addController(this);
  }

  hostConnected() {
    this.hostUpdated();
  }

  hostUpdated() {
    if (!this.host.open || this.host.docked) {
      this.hostDisconnected();
      return;
    }
    const root = this.host.getRootNode();
    if (!(root instanceof ShadowRoot)) return;
    const body = root.querySelector<HTMLElement>(".body");
    if (!body || this.body === body) return;
    this.body = body;
    this.observer = new ResizeObserver(this.place);
    this.observer.observe(body);
    window.addEventListener("resize", this.place);
    window.addEventListener("scroll", this.place, true);
    this.place();
  }

  hostDisconnected() {
    if (!this.body) return;
    this.observer?.disconnect();
    this.body = undefined;
    window.removeEventListener("resize", this.place);
    window.removeEventListener("scroll", this.place, true);
  }

  private place = () => {
    const drawer = this.host.shadowRoot?.querySelector<HTMLElement>(".hub-drawer");
    if (!drawer || !this.body) return;
    const rect = this.body.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const right = Math.min(window.innerWidth, rect.right);
    drawer.style.top = `${top}px`;
    drawer.style.right = `${window.innerWidth - right + 8}px`;
    drawer.style.width = `${Math.max(0, Math.min(400, right - Math.max(0, rect.left) - 16))}px`;
    drawer.style.maxHeight = `${Math.max(0, Math.min(window.innerHeight, rect.bottom) - top - 8)}px`;
  };
}
