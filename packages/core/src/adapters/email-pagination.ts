import { eastAsianWidth } from "get-east-asian-width";
import { graphemes } from "../graphemes.js";
import { MAX_EMAIL_PAGES } from "./email-limits.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./email-parser.js";

export interface EmailDisplayOptions {
  /** Omit address headers (From, To, Cc, Bcc, Reply-To) from display, text, and search (#920). */
  hideAddressHeaders?: boolean;
  /**
   * Show only the total attachment count instead of individual filenames/sizes across
   * rendered pages, extracted text, and search results (#1247).
   * Independent from `hideAddressHeaders`; does NOT modify filenames in the message body
   * or the original email bytes.
   */
  showAttachmentCountOnly?: boolean;
  /** Maximum pages produced during pagination (default `MAX_EMAIL_PAGES`, #1290). */
  maxPages?: number;
}

const EMOJI_CLUSTER = /\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\u20E3/u;

function graphemeColumns(cluster: string): number {
  if (cluster.length === 1 && cluster.charCodeAt(0) < 0x80) return 1;
  if (EMOJI_CLUSTER.test(cluster)) return 2;
  return eastAsianWidth(cluster.normalize("NFC").codePointAt(0) ?? 0);
}

export function measureEmailColumns(text: string): number {
  let total = 0;
  for (const cluster of graphemes(text)) total += graphemeColumns(cluster);
  return total;
}

type WrappedLineFits = (text: string, firstSegment: boolean) => boolean;
type EmailLineFits = (text: string, monospace: boolean, isTitle: boolean) => boolean;

export interface WrappedEmailLine {
  text: string;
  joinBefore: "\n" | " " | "\t" | "";
  /** Drawn in a fixed-width font to keep `<pre>` columns aligned (#2501). */
  monospace?: true;
}

const TAB_COLUMNS = 8;

/** Expands tabs to fixed stops, since canvas text draws a tab as a single space. */
function expandTabs(line: string): string {
  if (!line.includes("\t")) return line;
  let out = "";
  let column = 0;
  for (const cluster of graphemes(line)) {
    const width =
      cluster === "\t" ? TAB_COLUMNS - (column % TAB_COLUMNS) : graphemeColumns(cluster);
    out += cluster === "\t" ? " ".repeat(width) : cluster;
    column += width;
  }
  return out;
}

function wrapBodyLines(
  email: ParsedEmail,
  fitsLine?: EmailLineFits,
): Array<() => WrappedEmailLine[]> {
  const monospaceLines = new Set(email.monospaceLines);
  return email.bodyText.split(/\r\n?|\n/).map((line, i) => () => {
    const monospace = monospaceLines.has(i);
    const fits = fitsLine && ((text: string) => fitsLine(text, monospace, false));
    const segments = wrapEmailLineDetailed(monospace ? expandTabs(line) : line, undefined, fits);
    return monospace ? segments.map((seg) => ({ ...seg, monospace: true })) : segments;
  });
}

function softWrapSeparator(ch: string): " " | "\t" | "" {
  return ch === " " || ch === "\t" ? ch : "";
}

function flushWrappedSegment(
  current: string,
  ch: string,
  lastBreakIdx: number,
  out: WrappedEmailLine[],
  joinBefore: WrappedEmailLine["joinBefore"],
): { next: string; nextJoin: WrappedEmailLine["joinBefore"] } {
  const boundarySeparator = softWrapSeparator(ch);
  if (boundarySeparator) {
    out.push({ text: current, joinBefore });
    return { next: "", nextJoin: boundarySeparator };
  }
  if (lastBreakIdx > Math.floor(current.length * 0.4)) {
    out.push({ text: current.slice(0, lastBreakIdx), joinBefore });
    return {
      next: current.slice(lastBreakIdx + 1) + ch,
      nextJoin: softWrapSeparator(current.charAt(lastBreakIdx)),
    };
  }
  out.push({ text: current, joinBefore });
  return { next: ch, nextJoin: "" };
}

/** Wraps a single line into segments retaining soft-wrap joiners for cross-line search (#1024). */
export function wrapEmailLineDetailed(
  line: string,
  maxUnits = 74,
  fits?: WrappedLineFits,
): WrappedEmailLine[] {
  if (line.length === 0) return [{ text: "", joinBefore: "\n" }];
  const out: WrappedEmailLine[] = [];
  let current = "";
  let joinBefore: WrappedEmailLine["joinBefore"] = "\n";
  let width = 0;
  let lastBreakIdx = -1;
  for (const ch of graphemes(line)) {
    const cw = graphemeColumns(ch);
    if (current && (width + cw > maxUnits || fits?.(current + ch, out.length === 0) === false)) {
      const res = flushWrappedSegment(current, ch, lastBreakIdx, out, joinBefore);
      current = res.next;
      joinBefore = res.nextJoin;
      width = measureEmailColumns(current);
      lastBreakIdx = -1;
    } else {
      if (softWrapSeparator(ch)) lastBreakIdx = current.length;
      current += ch;
      width += cw;
    }
  }
  const last = out.at(-1);
  if (current || !last) out.push({ text: current, joinBefore });
  else last.text += joinBefore; // Keep a trailing separator without emitting an empty display row.
  return out;
}

/** Wraps a single line into multiple lines keeping CJK/ASCII visual width within `maxUnits`. */
export function wrapEmailLine(line: string, maxUnits = 74): string[] {
  return wrapEmailLineDetailed(line, maxUnits).map((seg) => seg.text);
}

function formatAttachmentsHeader(
  attachments: readonly ParsedEmailAttachment[],
  countOnly: boolean,
): string[] {
  if (countOnly) {
    return [`Attachments: ${attachments.length}`];
  }
  if (attachments.length === 0) return [];
  return [`Attachments: ${attachments.map((a) => `${a.filename} (${a.size} B)`).join(", ")}`];
}

function buildEmailHeaderLines(email: ParsedEmail, options?: EmailDisplayOptions): string[] {
  const hide = Boolean(options?.hideAddressHeaders);
  const countOnly = Boolean(options?.showAttachmentCountOnly);
  return [
    `Subject: ${email.subject}`,
    ...(!hide && email.from ? [`From: ${email.from}`] : []),
    ...(!hide && email.to ? [`To: ${email.to}`] : []),
    ...(!hide && email.cc ? [`Cc: ${email.cc}`] : []),
    ...(!hide && email.bcc ? [`Bcc: ${email.bcc}`] : []),
    ...(!hide && email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
    ...(email.date ? [`Date: ${email.date}`] : []),
    ...formatAttachmentsHeader(email.attachments, countOnly),
    "---",
  ];
}

export interface PaginatedEmailResult {
  pages: WrappedEmailLine[][];
  truncated: boolean;
}

/**
 * Paginates an email into wrapped lines while enforcing the shared `MAX_EMAIL_PAGES` cap (#1290).
 */
export function paginateEmailWithStats(
  email: ParsedEmail,
  linesPerPage: number,
  options?: EmailDisplayOptions,
  fitsLine?: EmailLineFits,
): PaginatedEmailResult {
  const safePerPage = Math.max(1, linesPerPage);
  const maxPages = Math.max(1, options?.maxPages ?? MAX_EMAIL_PAGES);
  const maxLines = maxPages * safePerPage;
  const wrapped: WrappedEmailLine[] = [];
  let truncated = false;

  const sourceLines = [
    ...buildEmailHeaderLines(email, options).map(
      (line, index) => () =>
        wrapEmailLineDetailed(
          line,
          undefined,
          fitsLine && ((text, first) => fitsLine(text, false, index === 0 && first)),
        ),
    ),
    ...wrapBodyLines(email, fitsLine),
  ];
  for (const wrapLine of sourceLines) {
    const segs = wrapLine();
    if (wrapped.length + segs.length > maxLines) {
      const remaining = maxLines - wrapped.length;
      if (remaining > 0) wrapped.push(...segs.slice(0, remaining));
      truncated = true;
      break;
    }
    wrapped.push(...segs);
  }

  const pages: WrappedEmailLine[][] = [];
  for (let i = 0; i < wrapped.length; i += safePerPage) {
    pages.push(wrapped.slice(i, i + safePerPage));
  }
  return {
    pages: pages.length > 0 ? pages : [[{ text: email.subject, joinBefore: "\n" }]],
    truncated,
  };
}

export function paginateEmailWrappedLines(
  email: ParsedEmail,
  linesPerPage: number,
  options?: EmailDisplayOptions,
): WrappedEmailLine[][] {
  return paginateEmailWithStats(email, linesPerPage, options).pages;
}

export function paginateEmailLines(
  email: ParsedEmail,
  linesPerPage: number,
  options?: EmailDisplayOptions,
): string[][] {
  return paginateEmailWrappedLines(email, linesPerPage, options).map((p) => p.map((l) => l.text));
}
