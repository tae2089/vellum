import type { RandomAccessSource } from "../random-access-source.js";
import type { CfbfDirEntry } from "./cfbf-reader.js";
import { type CfbfStreamDocument, openCfbfStream } from "./cfbf-stream.js";
import { withLazyReader } from "./email-body-parts.js";
import { sanitizeEmailHtml } from "./email-html.js";
import {
  EMAIL_WARNINGS,
  MAX_EMAIL_BODY_CHARS,
  MAX_EMAIL_HTML_INPUT_CHARS,
  MAX_MSG_PROPERTY_CHARS,
} from "./email-limits.js";
import { decodeBytesWithCharset } from "./email-mime-decode.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./email-parser.js";
import { decodeMapiString, readCodepage, readFiletimeDate, SUBSTG_RE } from "./msg-properties.js";
import { detectMsgHtmlCharset } from "./msg-text.js";

const ATTACH_DIR_RE = /^__attach_version1\.0_#[0-9A-Fa-f]+$/i;
const DEFAULT_MAX_TEXT_STREAM_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

interface TopPropsState {
  props: Map<string, string>;
  htmlBinary: Uint8Array | null;
  hasRtfCompressed: boolean;
}

function parseSubstgTag(name: string): { propId: string; typeCode: string } | null {
  const m = SUBSTG_RE.exec(name);
  if (!m?.[1] || !m[2]) return null;
  return { propId: m[1].toUpperCase(), typeCode: m[2].toUpperCase() };
}

async function applyTopLevelEntry(
  doc: CfbfStreamDocument,
  entry: CfbfDirEntry,
  ansiCharset: string,
  state: TopPropsState,
  warnings: Set<string>,
): Promise<void> {
  if (entry.type !== 2 || entry.path.includes("/")) return;
  const tag = parseSubstgTag(entry.name);
  if (!tag) return;
  const { propId, typeCode } = tag;
  if (propId === "1013" && typeCode === "0102" && entry.size <= DEFAULT_MAX_TEXT_STREAM_BYTES) {
    state.htmlBinary = await doc.readStream(entry, DEFAULT_MAX_TEXT_STREAM_BYTES);
    return;
  }
  if (propId === "1009" && typeCode === "0102") {
    state.hasRtfCompressed = entry.size > 0;
    return;
  }
  if (
    (typeCode !== "001F" && typeCode !== "001E") ||
    (state.props.has(propId) && typeCode === "001E") ||
    entry.size > DEFAULT_MAX_TEXT_STREAM_BYTES
  ) {
    return;
  }
  const maxChars =
    propId === "1013"
      ? MAX_EMAIL_HTML_INPUT_CHARS
      : propId === "1000"
        ? MAX_EMAIL_BODY_CHARS
        : MAX_MSG_PROPERTY_CHARS;
  const raw = await doc.readStream(entry, DEFAULT_MAX_TEXT_STREAM_BYTES);
  const val = decodeMapiString(raw, typeCode, ansiCharset, maxChars, () => {
    warnings.add(
      propId === "1013" ? EMAIL_WARNINGS.htmlTruncated : EMAIL_WARNINGS.msgPropertyTruncated,
    );
  });
  if (val) state.props.set(propId, val);
}

async function readTopLevelProps(
  doc: CfbfStreamDocument,
  ansiCharset: string,
  warnings: Set<string>,
): Promise<TopPropsState> {
  const state: TopPropsState = { props: new Map(), htmlBinary: null, hasRtfCompressed: false };
  for (const entry of doc.entries) {
    await applyTopLevelEntry(doc, entry, ansiCharset, state, warnings);
  }
  return state;
}

interface AttachMeta {
  filename: string;
  displayName: string;
  contentType: string;
  binaryEntry: CfbfDirEntry | null;
}

function applyAttachString(meta: AttachMeta, propId: string, val: string): void {
  if (propId === "3707") meta.filename = val;
  else if (propId === "3704" && !meta.filename) meta.filename = val;
  else if (propId === "3001") meta.displayName = val;
  else if (propId === "370E") meta.contentType = val;
}

async function readLazyAttachmentGroup(
  doc: CfbfStreamDocument,
  entries: readonly CfbfDirEntry[],
  ansiCharset: string,
  maxAttachmentBytes: number,
  warnings: Set<string>,
): Promise<ParsedEmailAttachment | null> {
  const meta: AttachMeta = {
    filename: "",
    displayName: "",
    contentType: "application/octet-stream",
    binaryEntry: null,
  };
  for (const entry of entries) {
    const tag = parseSubstgTag(entry.name);
    if (!tag) continue;
    if (tag.propId === "3701" && tag.typeCode === "0102") {
      meta.binaryEntry = entry;
      continue;
    }
    if ((tag.typeCode !== "001F" && tag.typeCode !== "001E") || entry.size > 65_536) continue;
    const raw = await doc.readStream(entry, 65_536);
    const val = decodeMapiString(raw, tag.typeCode, ansiCharset, MAX_MSG_PROPERTY_CHARS, () => {
      warnings.add(EMAIL_WARNINGS.msgPropertyTruncated);
    });
    if (val) applyAttachString(meta, tag.propId, val);
  }
  const name = meta.filename || meta.displayName || (meta.binaryEntry ? "attachment.bin" : "");
  if (!name && !meta.binaryEntry) return null;
  const attachment: ParsedEmailAttachment = {
    filename: name,
    contentType: meta.contentType,
    size: meta.binaryEntry?.size ?? 0,
  };
  const target = meta.binaryEntry;
  return target
    ? withLazyReader(attachment, () => doc.readStream(target, maxAttachmentBytes))
    : attachment;
}

function groupAttachmentEntries(entries: readonly CfbfDirEntry[]): Map<string, CfbfDirEntry[]> {
  const groups = new Map<string, CfbfDirEntry[]>();
  for (const entry of entries) {
    if (entry.type !== 2) continue;
    const sep = entry.path.indexOf("/");
    if (sep <= 0) continue;
    const folder = entry.path.slice(0, sep);
    if (!ATTACH_DIR_RE.test(folder)) continue;
    const list = groups.get(folder);
    if (list) list.push(entry);
    else groups.set(folder, [entry]);
  }
  return groups;
}

function resolveBody(
  top: TopPropsState,
  ansiCharset: string,
  warnings: Set<string>,
): { bodyText: string; monospaceLines?: number[] } {
  const plain = top.props.get("1000") ?? "";
  if (plain) return { bodyText: plain };
  const htmlStr =
    top.props.get("1013") ||
    (top.htmlBinary
      ? decodeBytesWithCharset(top.htmlBinary, detectMsgHtmlCharset(top.htmlBinary, ansiCharset))
      : "");
  if (htmlStr) {
    const sanitized = sanitizeEmailHtml(htmlStr);
    if (sanitized.truncated) warnings.add(EMAIL_WARNINGS.htmlTruncated);
    return {
      bodyText: sanitized.text,
      ...(sanitized.monospaceLines.length > 0 ? { monospaceLines: sanitized.monospaceLines } : {}),
    };
  }
  return {
    bodyText: top.hasRtfCompressed
      ? "[Compressed RTF body is not supported; please view in Outlook.]"
      : "",
  };
}

function formatFrom(props: ReadonlyMap<string, string>): string {
  const name = props.get("0C1A") ?? "";
  const email = props.get("5D01") ?? props.get("0C1F") ?? "";
  return name && email && !name.includes(email) ? `${name} <${email}>` : name || email;
}

/**
 * Streams an Outlook `.msg` CFBF container without reading attachment binary streams (`37010102`).
 * Each attachment gets a lazy reader invoked only when the user clicks Download (#3973, #3989).
 */
export async function parseMsgStream(
  source: RandomAccessSource,
  fileName: string,
  options?: { maxAttachmentBytes?: number },
): Promise<ParsedEmail> {
  const maxAttachmentBytes = options?.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  const doc = await openCfbfStream(source);
  const warnings = new Set<string>();
  const propEntry = doc.entries.find(
    (e) =>
      e.type === 2 && !e.path.includes("/") && e.name.toLowerCase() === "__properties_version1.0",
  );
  const propsRaw =
    propEntry && propEntry.size <= 1024 * 1024
      ? await doc.readStream(propEntry, 1024 * 1024)
      : null;
  const ansiCharset = readCodepage(propsRaw);
  const date = readFiletimeDate(propsRaw);
  const top = await readTopLevelProps(doc, ansiCharset, warnings);
  const attachments: ParsedEmailAttachment[] = [];
  for (const entries of groupAttachmentEntries(doc.entries).values()) {
    const att = await readLazyAttachmentGroup(
      doc,
      entries,
      ansiCharset,
      maxAttachmentBytes,
      warnings,
    );
    if (att) attachments.push(att);
  }
  const { props } = top;
  const cc = props.get("0E03");
  const bcc = props.get("0E02");
  return {
    format: "msg",
    subject: props.get("0037") || fileName,
    from: formatFrom(props),
    to: props.get("0E04") ?? "",
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    date,
    ...resolveBody(top, ansiCharset, warnings),
    attachments,
    ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
  };
}
