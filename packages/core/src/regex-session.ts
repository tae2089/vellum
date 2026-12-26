import { VellumError } from "./errors.js";
import { limitExceeded, MAX_SCANS, REGEX_SEARCH_MS } from "./regex-limits.js";
import type { RegexReply, RegexRequest } from "./worker/regex-worker.js";

export interface RegexSession {
  match(text: string): Promise<Array<{ start: number; length: number }>>;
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

function startThread(receive: (reply: RegexReply) => void, fail: () => void): RegexThread {
  if (typeof Worker !== "undefined") {
    const worker = new Worker(new URL("./worker/regex-worker.js", import.meta.url), {
      type: "module",
    });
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
  const worker = new threads.Worker(url);
  worker.on("message", receive);
  worker.on("error", fail);
  return worker;
}

/** One disposable worker and deadline per search, shared by every page and line pass. */
export async function withRegexSession<T>(
  regex: RegExp,
  run: (session: RegexSession) => Promise<T>,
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
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(limitExceeded()), REGEX_SEARCH_MS);
    if (!regex.global) throw failure();
    try {
      thread = startThread(
        (reply) => resolveMatch?.(reply),
        () => reject(failure()),
      );
    } catch {
      reject(failure());
    }
  });
  const session: RegexSession = {
    check,
    async match(text) {
      check();
      if (!thread || resolveMatch) throw failure();
      const reply = await new Promise<RegexReply>((resolve) => {
        resolveMatch = resolve;
        thread?.postMessage({ text, regex, remaining });
      });
      resolveMatch = undefined;
      check();
      if (!reply) throw limitExceeded();
      remaining -= reply.scans;
      return reply.matches;
    },
  };
  try {
    const result = await Promise.race([stop, run(session)]);
    check();
    return result;
  } finally {
    closed = true;
    resolveMatch = undefined;
    clearTimeout(timer);
    thread?.terminate();
  }
}
