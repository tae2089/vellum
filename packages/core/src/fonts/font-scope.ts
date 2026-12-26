import type { WebFontLoadResult } from "./font-loader.js";
import { FontRegistrations } from "./font-registrations.js";

/** Each committed document owns its faces independently of the shared download cache. */
export class FontScope {
  private closed = false;
  private readonly active = new FontRegistrations();
  private readonly pending = new Set<FontLoad>();

  track(load: FontLoad) {
    if (this.closed) load.release();
    else this.pending.add(load);
  }

  finish(load: FontLoad, commit: boolean) {
    if (!this.pending.delete(load)) return;
    if (commit) this.active.absorb(load.registrations);
  }

  release(): void {
    if (this.closed) return;
    this.closed = true;
    for (const load of this.pending) load.release();
    this.active.release();
  }
}

/** Temporary ownership during fetch and browser parsing. A direct caller can
 * release its result, while an adapter transfers ownership to the document. */
export class FontLoad {
  readonly registrations = new FontRegistrations();
  private cancelled = false;

  constructor(
    private readonly loads: Set<FontLoad>,
    private readonly scope?: FontScope,
  ) {
    loads.add(this);
    scope?.track(this);
  }

  get active() {
    return !this.cancelled;
  }

  readonly release = () => {
    if (this.cancelled) return;
    this.cancelled = true;
    this.loads.delete(this);
    this.scope?.finish(this, false);
    this.registrations.release();
  };

  finish(result: WebFontLoadResult): WebFontLoadResult {
    if (this.cancelled) return { familyMap: new Map(), loadedAssets: [] };
    if (this.scope) {
      this.scope.finish(this, true);
      this.release();
      return result;
    }
    if (!result.loadedAssets.length || typeof document === "undefined") {
      this.release();
      return result;
    }
    return { ...result, release: this.release };
  }
}
