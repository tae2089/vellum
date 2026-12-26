import { FontScope } from "../fonts/font-scope.js";
import type { EngineOptions } from "../types.js";
import { AdapterLoad, onLoadCancelled } from "./adapter-load.js";

/** Keep the displayed document's fonts until the engine publishes its replacement. */
export class OfficeDocumentLoad {
  private readonly requests = new AdapterLoad();
  private active?: FontScope;
  private pending?: FontScope;

  begin(options: EngineOptions) {
    const check = this.requests.begin(options);
    this.pending?.release();
    const scope = new FontScope();
    this.pending = scope;

    const discard = () => {
      if (this.pending !== scope) return;
      this.pending = undefined;
      scope.release();
    };
    onLoadCancelled(options, discard);
    const commit = (publish: () => void) => {
      check.commit(() => {
        publish();
        this.active?.release();
        this.active = scope;
        this.pending = undefined;
      }, discard);
    };
    return { check, scope, commit, discard };
  }

  invalidate(): void {
    this.requests.invalidate();
    this.pending?.release();
    this.active?.release();
    this.pending = this.active = undefined;
  }
}
