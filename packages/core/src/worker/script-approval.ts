import { approveScript, deniedScript, type TrustedTypesPolicyLike } from "../trusted-scripts.js";

// Module state belongs to one dedicated Worker. A replacement Worker gets a
// new channel, even if both Workers use the same WASM assets.
let host: MessagePort | undefined;
let localPolicy: TrustedTypesPolicyLike | undefined;
let pendingUrl: string | undefined;

export function acceptScriptPolicy(event: MessageEvent<unknown>): boolean {
  if ((event.data as { type?: unknown } | null)?.type !== "vellum-script-policy") return false;
  const port = event.ports[0];
  if (host || !port) throw deniedScript();
  host = port;
  return true;
}

function askHost(port: MessagePort, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const done = (ok: boolean) => {
      clearTimeout(timer);
      port1.close();
      if (ok) resolve();
      else reject(deniedScript());
    };
    const timer = setTimeout(() => done(false), 10_000);
    port1.onmessage = (event: MessageEvent<unknown>) => done(event.data === true);
    port1.onmessageerror = () => done(false);
    try {
      port.postMessage(url, [port2]);
    } catch {
      port2.close();
      done(false);
    }
  });
}

interface TrustedTypesFactory {
  createPolicy(
    name: string,
    rules: { createScriptURL(input: string): string },
  ): TrustedTypesPolicyLike;
}

export async function workerScriptUrl(
  url: string,
  policy?: TrustedTypesPolicyLike,
): Promise<string> {
  if (policy) return approveScript(policy, url);
  if (!host) return url;
  await askHost(host, url);
  const factory = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  if (!factory) return url;
  // Create the native value in this realm, solely for the exact URL the
  // parent just approved. No other URL can be minted through this policy.
  localPolicy ??= factory.createPolicy("vellum-worker", {
    createScriptURL(input) {
      if (input !== pendingUrl) throw deniedScript();
      return input;
    },
  });
  pendingUrl = url;
  try {
    return approveScript(localPolicy, url);
  } finally {
    pendingUrl = undefined;
  }
}
