import { approveScript, deniedScript, type TrustedTypesPolicyLike } from "./trusted-scripts.js";

// Keep the new Worker(new URL(...)) expression intact at the call site so
// bundlers resolve the actual entry chunk before it goes to the host policy.
export function scriptWorker(policy?: TrustedTypesPolicyLike): typeof Worker {
  if (!policy) return globalThis.Worker;
  const hostPolicy = policy;
  return class extends globalThis.Worker {
    private readonly port: MessagePort;

    constructor(url: URL | string, options?: WorkerOptions) {
      const entry = approveScript(hostPolicy, String(url));
      super(entry, options);
      const { port1, port2 } = new MessageChannel();
      this.port = port1;
      // Functions and native TrustedScriptURL instances cannot be cloned.
      // Send one dedicated channel before any document or init requests.
      port1.onmessage = (event: MessageEvent<unknown>) => {
        const reply = event.ports[0];
        if (!reply) return;
        let approved = false;
        try {
          if (typeof event.data !== "string") throw deniedScript();
          approveScript(hostPolicy, event.data);
          approved = true;
        } catch {
          // Send only the decision back across the boundary.
        }
        reply.postMessage(approved);
        reply.close();
      };
      try {
        this.postMessage({ type: "vellum-script-policy" }, [port2]);
      } catch {
        this.terminate();
        port2.close();
        throw deniedScript();
      }
    }

    override terminate(): void {
      this.port.close();
      super.terminate();
    }
  };
}
