import { type AssetIntegrityMap, verifiedAsset } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import type { TrustedTypesPolicyLike } from "../trusted-scripts.js";
import { workerScriptUrl } from "./script-approval.js";

/** Keep the same checked bytes through import, including when HTTP caching is disabled. */
export async function importRuntime<T>(
  base: string,
  name: string,
  digest?: string,
  policy?: TrustedTypesPolicyLike,
): Promise<T> {
  const blob =
    digest !== undefined
      ? URL.createObjectURL(
          new Blob([await verifiedAsset(base, name, digest)], { type: "text/javascript" }),
        )
      : undefined;
  try {
    const url = await workerScriptUrl(blob ?? `${base}/${name}`, policy);
    return (await import(/* @vite-ignore */ url)) as T;
  } finally {
    if (blob) URL.revokeObjectURL(blob);
  }
}

function sortedDigests(integrity: AssetIntegrityMap) {
  return Object.entries(integrity).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** One initialization per Worker. Never reuse a module under a different asset policy. */
export class RuntimeInit {
  private current?: { key: string; promise: Promise<string> };

  start(
    base: string,
    integrity: AssetIntegrityMap | undefined,
    load: () => Promise<string>,
    customFontUrl?: string,
    fontIntegrity?: FontIntegrity,
  ): Promise<string> {
    const key = JSON.stringify([
      base,
      customFontUrl,
      sortedDigests(integrity ?? {}),
      // An empty font allowlist excludes every entry. Omission keeps legacy behavior.
      fontIntegrity && sortedDigests(fontIntegrity),
    ]);
    if (this.current) {
      if (key === this.current.key) return this.current.promise;
      return Promise.reject(
        new VellumError("WASM_LOAD_FAILED", "Worker asset configuration changed."),
      );
    }
    const promise = load().catch((error) => {
      this.current = undefined;
      if (error instanceof VellumError) throw error;
      throw new VellumError("WASM_LOAD_FAILED", "Failed to load runtime modules.", {
        cause: error,
      });
    });
    this.current = { key, promise };
    return promise;
  }
}
