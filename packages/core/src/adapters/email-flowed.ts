import { extractHeaderParamLinear } from "./email-headers.js";

const SIGNATURE_SEPARATOR = "-- ";

interface FlowedLine {
  depth: number;
  text: string;
}

/** Splits off quote marks, then removes one space-stuffing space (RFC 3676 §4.4, §4.5). */
function parseFlowedLine(line: string): FlowedLine {
  let depth = 0;
  while (line.charCodeAt(depth) === 62) depth += 1;
  const textStart = line.charCodeAt(depth) === 32 ? depth + 1 : depth;
  return { depth, text: line.slice(textStart) };
}

function formatParagraph(depth: number, text: string): string {
  if (depth === 0) return text;
  const marks = ">".repeat(depth);
  return text ? `${marks} ${text}` : marks;
}

/** Joins soft line breaks of `format=flowed` text within one quote depth (RFC 3676 §4, #2477). */
function joinFlowedLines(text: string, deleteSpace: boolean): string {
  const out: string[] = [];
  let open: { depth: number; chunks: string[] } | null = null;
  const closeParagraph = () => {
    if (open) out.push(formatParagraph(open.depth, open.chunks.join("")));
    open = null;
  };
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = parseFlowedLine(raw);
    const isSignature = line.text === SIGNATURE_SEPARATOR;
    if (open && (isSignature || open.depth !== line.depth)) closeParagraph();
    const isSoftBreak = !isSignature && line.text.endsWith(" ");
    open ??= { depth: line.depth, chunks: [] };
    open.chunks.push(isSoftBreak && deleteSpace ? line.text.slice(0, -1) : line.text);
    if (!isSoftBreak) closeParagraph();
  }
  closeParagraph();
  return out.join("\n");
}

/** Applies the `format` and `delsp` parameters of a `text/plain` content type. */
export function applyPlainTextFormat(text: string, contentType: string): string {
  if (extractHeaderParamLinear(contentType, "format")?.toLowerCase() !== "flowed") return text;
  const deleteSpace = extractHeaderParamLinear(contentType, "delsp")?.toLowerCase() === "yes";
  return joinFlowedLines(text, deleteSpace);
}
