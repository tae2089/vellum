import { VellumError } from "./errors.js";

/** Native TrustedScriptURL objects retain their browser brand at the Worker sink. */
export interface TrustedTypesPolicyLike {
  createScriptURL(input: string): string | { toString(): string };
}

export function deniedScript(): VellumError {
  return new VellumError("WASM_LOAD_FAILED", "The host did not approve this script.");
}

/** A host may allow or refuse a known module, never redirect its implementation. */
export function approveScript(policy: TrustedTypesPolicyLike, url: string): string {
  try {
    const trusted = policy.createScriptURL(url);
    if (trusted && String(trusted) === url) return trusted as string;
  } catch {
    // Do not propagate policy exceptions containing host details.
  }
  throw deniedScript();
}

/**
 * Bundlers need literal import expressions to emit split chunks. Check the
 * logical module URL before invoking that exact, immutable import expression.
 */
export async function importBundled<T>(
  policy: TrustedTypesPolicyLike | undefined,
  baseUrl: string,
  specifier: string,
  load: () => Promise<T>,
): Promise<T> {
  if (policy) approveScript(policy, new URL(specifier, baseUrl).href);
  return load();
}
