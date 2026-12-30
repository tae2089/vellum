import { VellumError } from "./errors.js";
import { limitExceeded, MAX_SCANS, REGEX_SEARCH_MS } from "./regex-limits.js";
import { approveScript, type TrustedTypesPolicyLike } from "./trusted-scripts.js";
import type { RegexReply, RegexRequest } from "./worker/regex-worker.js";
import { workerScriptUrl } from "./worker/script-approval.js";

export interface RegexSession {
  match(text: string, wholeGraphemes?: boolean): Promise<Array<{ start: number; length: number }>>;
  check(): void;
}

interface RegexThread {
  postMessage(request: RegexRequest): void;
  terminate(): void;
}

interface NodeThread extends RegexThread {
  on(event: "message", handler: (reply: RegexReply) => void): void;
  on(event: "error", handler: () => void): void;
}

// Retain the bundler's literal entry expression while awaiting host approval
// inside a PDF Worker. Office searches can consult the policy directly.
class RegexWorkerEntry {
  constructor(
    private url: URL,
    private options: WorkerOptions,
  ) {}

  async open(policy?: TrustedTypesPolicyLike) {
    const url = await workerScriptUrl(this.url.href, policy);
    return new globalThis.Worker(url, this.options);
  }
}

async function startThread(
  receive: (reply: RegexReply) => void,
  fail: () => void,
  policy?: TrustedTypesPolicyLike,
): Promise<RegexThread> {
  if (typeof globalThis.Worker !== "undefined") {
    const Worker = RegexWorkerEntry;
    const entry = new Worker(new URL("./worker/regex-worker.js", import.meta.url), {
      type: "module",
    });
    const worker = await entry.open(policy);
    worker.onmessage = (event: MessageEvent<RegexReply>) => receive(event.data);
    worker.onerror = (event) => {
      // Keep nested worker errors from terminating the parent PDF worker.
      event.preventDefault();
      fail();
    };
    worker.onmessageerror = fail;
    return worker;
  }
  // Headless Node hosts use the same worker entry, without a browser bundle dependency.
  const runtime = globalThis as typeof globalThis & {
    process?: { getBuiltinModule?(name: string): Record<"Worker", new (url: URL) => NodeThread> };
  };
  const threads = runtime.process?.getBuiltinModule?.("node:worker_threads");
  if (!threads) throw new VellumError("SEARCH_FAILED", "Regex search requires a Worker.");
  const url = new URL(import.meta.url);
  url.pathname = url.pathname.replace(/regex-session\.(js|ts)$/, "worker/regex-worker.$1");
  if (policy) approveScript(policy, url.href);
  const worker = new threads.Worker(url);
  worker.on("message", receive);
  worker.on("error", fail);
  return worker;
}

/** One disposable worker and deadline per search, shared by every page and line pass. */
export async function withRegexSession<T>(
  regex: RegExp,
  run: (session: RegexSession) => Promise<T>,
  policy?: TrustedTypesPolicyLike,
): Promise<T> {
  const deadline = performance.now() + REGEX_SEARCH_MS;
  let remaining = MAX_SCANS;
  let thread: RegexThread | undefined;
  let closed = false;
  let resolveMatch: ((reply: RegexReply) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (closed || performance.now() >= deadline) throw limitExceeded();
  };
  const failure = () => new VellumError("SEARCH_FAILED", "Regex search worker failed.");
  let fail!: () => void;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(limitExceeded()), REGEX_SEARCH_MS);
    fail = () => reject(failure());
  });
  const running = async () => {
    if (!regex.global) throw failure();
    try {
      const next = await startThread((reply) => resolveMatch?.(reply), fail, policy);
      if (closed) {
        next.terminate();
        throw limitExceeded();
      }
      thread = next;
    } catch (error) {
      throw error instanceof VellumError ? error : failure();
    }
    return run(session);
  };
  const session: RegexSession = {
    check,
    async match(text, wholeGraphemes) {
      check();
      if (!thread || resolveMatch) throw failure();
      const reply = await new Promise<RegexReply>((resolve) => {
        resolveMatch = resolve;
        thread?.postMessage({ text, regex, remaining, wholeGraphemes });
      });
      resolveMatch = undefined;
      check();
      if (!reply) throw limitExceeded();
      remaining -= reply.scans;
      return reply.matches;
    },
  };
  try {
    const result = await Promise.race([stop, running()]);
    check();
    return result;
  } finally {
    closed = true;
    resolveMatch = undefined;
    clearTimeout(timer);
    thread?.terminate();
  }
}
