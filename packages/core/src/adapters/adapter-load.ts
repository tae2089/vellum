import { VellumError } from "../errors.js";
import type { EngineOptions } from "../types.js";

type Action = () => void;
type Request = {
  onCancel?: Action;
  onAbort?: Action;
  current: () => boolean;
  publish?: Action;
  discard?: Action;
};

// Don't serialize callbacks into Worker messages or expose them to host adapters.
const requests = new WeakMap<EngineOptions, Request>();

export function guardLoad<T extends EngineOptions>(
  options: T,
  current: () => boolean,
  onAbort?: Action,
): T {
  requests.set(options, { current, onAbort });
  return options;
}

/** A candidate can already own resources while its adapter is still awaiting
 * a browser operation and is not yet the engine's active adapter. */
export class EngineLoads {
  private pending?: Request;
  private epoch = 0;
  get id() {
    return this.epoch;
  }

  begin(options: EngineOptions, onAbort: (id: number) => void) {
    const id = ++this.epoch;
    const previous = this.pending;
    this.pending = { current: () => id === this.epoch, onAbort: () => onAbort(id) };
    requests.set(options, this.pending);
    previous?.onCancel?.();
    return id;
  }

  clear() {
    this.epoch++;
    const previous = this.pending;
    this.pending = undefined;
    previous?.onCancel?.();
  }
}

export function onLoadCancelled(options: EngineOptions, action: Action) {
  const request = requests.get(options);
  if (request) request.onCancel = action;
}

export function workerAbortHandler(options: EngineOptions) {
  return requests.get(options)?.onAbort;
}

export async function withLoadGuard<T>(
  options: EngineOptions,
  check: Action,
  load: (guarded: EngineOptions) => Promise<T>,
): Promise<T> {
  const own = !requests.has(options);
  const guarded = own
    ? guardLoad({ ...options }, () => {
        check();
        return true;
      })
    : options;
  try {
    const result = await load(guarded);
    check();
    if (own) finishLoad(guarded, true);
    return result;
  } finally {
    if (own) finishLoad(guarded, false);
  }
}

export function progressiveOptions<T extends EngineOptions>(base: EngineOptions, options: T): T {
  const request = requests.get(base);
  if (request) requests.set(options, request);
  return options;
}

function assertCurrent(current: boolean): void {
  if (!current) throw new VellumError("DOCUMENT_OPEN_FAILED", "Document load was superseded.");
}

export function checkRequest(options: EngineOptions) {
  assertCurrent(requests.get(options)?.current() ?? true);
}

// Only publish together with the engine's DocumentInfo. A new load can start
// between the adapter promise resolving and the engine resuming its await.
export function finishLoad(options: EngineOptions, publish: boolean) {
  const request = requests.get(options);
  if (!request) return;
  request.onCancel = undefined;
  if (!request.publish) return;
  if (publish) request.publish();
  else request.discard?.();
  request.publish = undefined;
  request.discard = undefined;
}

/** Invalidate direct loads on replacement/disposal and engine loads across formats. */
export class AdapterLoad {
  private epoch = 0;

  begin(options: EngineOptions) {
    checkRequest(options);
    const request = requests.get(options);
    const epoch = ++this.epoch;
    const check = () => assertCurrent(epoch === this.epoch && (!request || request.current()));
    function commit(apply: Action, discard?: Action) {
      try {
        check();
      } catch (error) {
        discard?.();
        throw error;
      }
      if (!request) return apply();
      request.publish = () => {
        check();
        apply();
      };
      request.discard = discard;
    }
    return Object.assign(check, { commit });
  }

  invalidate(): void {
    this.epoch++;
  }
}
