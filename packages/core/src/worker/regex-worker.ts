// This worker holds no document handles. A caller can terminate it mid-match.
export interface RegexRequest {
  text: string;
  regex: RegExp;
  remaining: number;
  wholeGraphemes?: boolean;
}

export type RegexReply = {
  matches: Array<{ start: number; length: number }>;
  scans: number;
} | null;

function search({ text, regex, remaining, wholeGraphemes }: RegexRequest): RegexReply {
  const matches = [];
  const segments =
    wholeGraphemes && typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)
      : undefined;
  const isBoundary = (offset: number) =>
    offset === text.length || segments?.containing(offset)?.index === offset;
  const unicode = regex.unicode || regex.flags.includes("v");
  for (let scans = 1; scans <= remaining; scans++) {
    const match = regex.exec(text);
    if (!match) return { matches, scans };
    const length = match[0].length;
    const start = match.index;
    if (length && (!segments || (isBoundary(start) && isBoundary(start + length)))) {
      matches.push({ start, length });
    } else {
      // Empty matches and rejected candidates must advance without skipping an overlap.
      const codePoint = text.codePointAt(start) ?? 0;
      regex.lastIndex = start + (unicode && codePoint > 0xffff ? 2 : 1);
    }
  }
  return null;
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
