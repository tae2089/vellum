import "@angular/compiler";
import { ChangeDetectorRef, Component, inject, ViewChild } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { VellumWorkspace } from "@vellum-sdk/angular/workspace";
@Component({
  selector: "test-host",
  imports: [VellumWorkspace],
  template: `<ng-vellum-workspace [splitMode]="splitMode" [readOnly]="readOnly" (error)="record($event)" />`,
})
export class Host {
  readonly change = inject(ChangeDetectorRef);
  @ViewChild(VellumWorkspace) api?: VellumWorkspace;
  splitMode = false;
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
