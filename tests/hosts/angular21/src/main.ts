import "@angular/compiler";
import { ChangeDetectorRef, Component, inject, ViewChild } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { VellumViewer } from "@vellum-sdk/angular";
@Component({
  selector: "test-host",
  imports: [VellumViewer],
  template: `<ng-vellum-viewer [src]="src" [readOnly]="readOnly" (pageChange)="record($event)" (externalLink)="$event.preventDefault()" />`,
})
export class Host {
  readonly change = inject(ChangeDetectorRef);
  @ViewChild(VellumViewer) api?: VellumViewer;
  src?: File;
  readOnly = false;
  events: Event[] = [];
  record(e: Event) {
    this.events.push(e);
  }
}
const app = await bootstrapApplication(Host);
const ref = app.components[0];
const host = ref.instance as Host;
Object.assign(window, {
  fixture: {
    getHandle: () => host.api,
    events: host.events,
    update: (props: Partial<Host>) => {
      Object.assign(host, props);
      host.change.markForCheck();
      host.change.detectChanges();
    },
    unmount: () => app.destroy(),
  },
});
