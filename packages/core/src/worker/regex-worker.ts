// This worker holds no document handles. A caller can terminate it mid-match.
export interface RegexRequest {
  text: string;
  regex: RegExp;
  remaining: number;
}

export type RegexReply = {
  matches: Array<{ start: number; length: number }>;
  scans: number;
} | null;

function search({ text, regex, remaining }: RegexRequest): RegexReply {
  const matches = [];
  let scans = 0;
  // matchAll performs Unicode-aware advancement for empty matches.
  for (const match of text.matchAll(regex)) {
    if (++scans > remaining) return null;
    if (match[0].length) matches.push({ start: match.index, length: match[0].length });
  }
  if (++scans > remaining) return null;
  return { matches, scans };
}

interface NodePort {
  on(event: "message", handler: (request: RegexRequest) => void): void;
  postMessage(reply: RegexReply): void;
}

if (typeof self !== "undefined") {
  self.onmessage = (event: MessageEvent<RegexRequest>) => self.postMessage(search(event.data));
} else {
  const runtime = globalThis as typeof globalThis & {
    process: { getBuiltinModule(name: string): { parentPort: NodePort } };
  };
  const port = runtime.process.getBuiltinModule("node:worker_threads").parentPort;
  port.on("message", (request) => port.postMessage(search(request)));
}
