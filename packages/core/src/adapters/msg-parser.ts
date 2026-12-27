import { VellumError } from "../errors.js";
import type { CfbfDirEntry, CfbfDocument } from "./cfbf-reader.js";
import { sanitizeEmailHtml } from "./email-html.js";
import {
  EMAIL_WARNINGS,
  MAX_EMAIL_BODY_CHARS,
  MAX_EMAIL_HTML_INPUT_CHARS,
  MAX_MSG_PROPERTY_CHARS,
} from "./email-limits.js";
import { decodeBytesWithCharset } from "./email-mime-decode.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./email-parser.js";
import { type MsgCfbfOptions, parseMsgCfbf } from "./msg-cfbf-guard.js";
import { cleanMsgTextWithStats, detectMsgHtmlCharset } from "./msg-text.js";

export { cleanMsgTextWithStats, detectMsgHtmlCharset };

const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });

const SUBSTG_RE = /^__substg1\.0_([0-9A-Fa-f]{4})([0-9A-Fa-f]{4})$/;
const ATTACH_DIR_RE = /^__attach_version1\.0_#[0-9A-Fa-f]+$/i;
const EPOCH_DIFF_MS = 11_644_473_600_000;

const CODEPAGE_MAP: Record<number, string> = {
  949: "euc-kr",
  51949: "euc-kr",
  932: "shift_jis",
  936: "gbk",
  950: "big5",
  1250: "windows-1250",
  1251: "windows-1251",
  1252: "windows-1252",
  1253: "windows-1253",
  1254: "windows-1254",
  28591: "iso-8859-1",
  28592: "iso-8859-2",
  20127: "utf-8",
  65001: "utf-8",
};

function readPropsRaw(doc: CfbfDocument): Uint8Array | null {
  const propEntry = doc.entries.find(
    (e) =>
      e.type === 2 && !e.path.includes("/") && e.name.toLowerCase() === "__properties_version1.0",
  );
  return propEntry ? doc.readStream(propEntry) : null;
}

function readCodepage(raw: Uint8Array | null): string {
  if (!raw) return "utf-8";
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let fallbackCp: number | null = null;
  for (let off = 32; off + 16 <= raw.byteLength; off += 16) {
    const tag = view.getUint32(off, true);
    const id = tag >>> 16;
    const type = tag & 0xffff;
    if (type !== 0x0003) continue;
    const val = view.getUint32(off + 8, true);
    if (id === 0x3fde) return CODEPAGE_MAP[val] ?? "utf-8";
    if (id === 0x3ffd) fallbackCp = val;
  }
  return fallbackCp !== null ? (CODEPAGE_MAP[fallbackCp] ?? "utf-8") : "utf-8";
}

function decodeMapiString(
  raw: Uint8Array,
  typeCode: string,
  ansiCharset: string,
  maxChars: number,
  onTruncate?: () => void,
): string {
  const upper = typeCode.toUpperCase();
  const decoded =
    upper === "001F" ? utf16Decoder.decode(raw) : decodeBytesWithCharset(raw, ansiCharset);
  const cleaned = cleanMsgTextWithStats(decoded, maxChars);
  if (cleaned.truncated) onTruncate?.();
  return cleaned.text;
}

interface TopLevelProps {
  props: Map<string, string>;
  htmlBinary: Uint8Array | null;
  hasRtfCompressed: boolean;
}

function recordTopLevelEntry(
  doc: CfbfDocument,
  entry: CfbfDirEntry,
  ansiCharset: string,
  out: TopLevelProps,
  warnings: Set<string>,
): void {
  if (entry.type !== 2 || entry.path.includes("/")) return;
  const m = SUBSTG_RE.exec(entry.name);
  if (!m?.[1] || !m[2]) return;
  const propId = m[1].toUpperCase();
  const typeCode = m[2].toUpperCase();
  if (propId === "1013" && typeCode === "0102") {
    out.htmlBinary = doc.readStream(entry);
    return;
  }
  if (propId === "1009" && typeCode === "0102") {
    out.hasRtfCompressed = entry.size > 0;
    return;
  }
  if (typeCode !== "001F" && typeCode !== "001E") return;
  if (out.props.has(propId) && typeCode === "001E") return;
  const maxChars =
    propId === "1013"
      ? MAX_EMAIL_HTML_INPUT_CHARS
      : propId === "1000"
        ? MAX_EMAIL_BODY_CHARS
        : MAX_MSG_PROPERTY_CHARS;
  const warning =
    propId === "1013" ? EMAIL_WARNINGS.htmlTruncated : EMAIL_WARNINGS.msgPropertyTruncated;
  const val = decodeMapiString(doc.readStream(entry), typeCode, ansiCharset, maxChars, () => {
    warnings.add(warning);
  });
  if (val) out.props.set(propId, val);
}

function readTopLevelProps(
  doc: CfbfDocument,
  ansiCharset: string,
  warnings: Set<string>,
): TopLevelProps {
  const out: TopLevelProps = { props: new Map(), htmlBinary: null, hasRtfCompressed: false };
  for (const entry of doc.entries) recordTopLevelEntry(doc, entry, ansiCharset, out, warnings);
  return out;
}

function readFiletimeDate(raw: Uint8Array | null): string {
  if (!raw) return "";
  // Top-level message __properties_version1.0 has a 32-byte header, then 16-byte property entries.
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let off = 32; off + 16 <= raw.byteLength; off += 16) {
    const tag = view.getUint32(off, true);
    const id = tag >>> 16;
    const type = tag & 0xffff;
    if (type === 0x0040 && (id === 0x0039 || id === 0x0e06)) {
      const lo = view.getUint32(off + 8, true);
      const hi = view.getUint32(off + 12, true);
      const ticks = hi * 0x100000000 + lo;
      const ms = ticks / 10_000 - EPOCH_DIFF_MS;
      if (Number.isFinite(ms) && ms > 0) return new Date(ms).toUTCString();
    }
  }
  return "";
}

interface AttachmentState {
  filename: string;
  displayName: string;
  contentType: string;
  size: number;
  hasEmbeddedMsg: boolean;
  embeddedSubject: string;
  embeddedSize: number;
}

function applyEmbeddedMsgProp(
  state: AttachmentState,
  doc: CfbfDocument,
  entry: CfbfDirEntry,
  ansiCharset: string,
  warnings: Set<string>,
): void {
  state.hasEmbeddedMsg = true;
  state.embeddedSize += entry.size;
  const m = SUBSTG_RE.exec(entry.name);
  if (!m?.[1] || !m[2]) return;
  const propId = m[1].toUpperCase();
  const typeCode = m[2].toUpperCase();
  if (propId === "0037" && (typeCode === "001F" || typeCode === "001E")) {
    const val = decodeMapiString(
      doc.readStream(entry),
      typeCode,
      ansiCharset,
      MAX_MSG_PROPERTY_CHARS,
      () => warnings.add(EMAIL_WARNINGS.msgPropertyTruncated),
    );
    if (val && (!state.embeddedSubject || typeCode === "001F")) state.embeddedSubject = val;
  }
}

function applyAttachmentProp(
  state: AttachmentState,
  doc: CfbfDocument,
  entry: CfbfDirEntry,
  ansiCharset: string,
  warnings: Set<string>,
): void {
  if (entry.path.toLowerCase().includes("__substg1.0_3701000d/")) {
    applyEmbeddedMsgProp(state, doc, entry, ansiCharset, warnings);
    return;
  }
  const m = SUBSTG_RE.exec(entry.name);
  if (!m?.[1] || !m[2]) return;
  const propId = m[1].toUpperCase();
  const typeCode = m[2].toUpperCase();
  if (propId === "3701" && typeCode === "0102") {
    state.size = entry.size;
    return;
  }
  if (typeCode !== "001F" && typeCode !== "001E") return;
  const value = decodeMapiString(
    doc.readStream(entry),
    typeCode,
    ansiCharset,
    MAX_MSG_PROPERTY_CHARS,
    () => warnings.add(EMAIL_WARNINGS.msgPropertyTruncated),
  );
  if (!value) return;
  if (propId === "3707") state.filename = value;
  else if (propId === "3704" && !state.filename) state.filename = value;
  else if (propId === "3001") state.displayName = value;
  else if (propId === "370E") state.contentType = value;
}

function parseAttachmentGroup(
  doc: CfbfDocument,
  entries: readonly CfbfDirEntry[],
  ansiCharset: string,
  warnings: Set<string>,
): ParsedEmailAttachment | null {
  const state: AttachmentState = {
    filename: "",
    displayName: "",
    contentType: "application/octet-stream",
    size: 0,
    hasEmbeddedMsg: false,
    embeddedSubject: "",
    embeddedSize: 0,
  };
  for (const entry of entries) applyAttachmentProp(state, doc, entry, ansiCharset, warnings);
  if (state.hasEmbeddedMsg && !state.filename) {
    const subj = state.embeddedSubject || state.displayName || "attached-message";
    return {
      filename: subj.toLowerCase().endsWith(".msg") ? subj : `${subj}.msg`,
      contentType: "message/rfc822",
      size: state.embeddedSize,
    };
  }
  const filename = state.filename || state.displayName;
  return filename || state.size > 0
    ? {
        filename: filename || "attachment.bin",
        contentType: state.hasEmbeddedMsg ? "message/rfc822" : state.contentType,
        size: state.size || state.embeddedSize,
      }
    : null;
}

function readAttachments(
  doc: CfbfDocument,
  ansiCharset: string,
  warnings: Set<string>,
): ParsedEmailAttachment[] {
  const groups = new Map<string, CfbfDirEntry[]>();
  for (const entry of doc.entries) {
    if (entry.type !== 2) continue;
    const sep = entry.path.indexOf("/");
    if (sep <= 0) continue;
    const folder = entry.path.slice(0, sep);
    if (!ATTACH_DIR_RE.test(folder)) continue;
    const list = groups.get(folder);
    if (list) list.push(entry);
    else groups.set(folder, [entry]);
  }
  const out: ParsedEmailAttachment[] = [];
  for (const entries of groups.values()) {
    const parsed = parseAttachmentGroup(doc, entries, ansiCharset, warnings);
    if (parsed) out.push(parsed);
  }
  return out;
}

function resolveMsgBodyText(
  top: TopLevelProps,
  ansiCharset: string,
  warnings: Set<string>,
  customStripHtml?: (html: string) => string,
): string {
  const plainBody = top.props.get("1000") ?? "";
  if (plainBody) return plainBody;
  const htmlStr =
    top.props.get("1013") ||
    (top.htmlBinary
      ? decodeBytesWithCharset(top.htmlBinary, detectMsgHtmlCharset(top.htmlBinary, ansiCharset))
      : "");
  if (htmlStr) {
    if (customStripHtml) return customStripHtml(htmlStr);
    const sanitized = sanitizeEmailHtml(htmlStr);
    if (sanitized.truncated) warnings.add(EMAIL_WARNINGS.htmlTruncated);
    return sanitized.text;
  }
  if (top.hasRtfCompressed) {
    return "[Compressed RTF body is not supported; please view in Outlook.]";
  }
  return "";
}

function resolveMsgSender(props: ReadonlyMap<string, string>): string {
  const senderName = props.get("0C1A") ?? "";
  const addrType = (props.get("0C1E") ?? props.get("0064") ?? "").toUpperCase();
  // 0065 belongs to the represented person (0042), who differs from the sender on delegated mail.
  const representedName = props.get("0042") ?? "";
  const isDelegated = !!senderName && !!representedName && representedName !== senderName;
  const representedEmail = isDelegated ? "" : (props.get("0065") ?? "");
  const candidates = [props.get("5D01") ?? "", props.get("0C1F") ?? "", representedEmail];
  const smtpEmail = candidates.find((c) => c.includes("@") && !c.startsWith("/")) ?? "";
  const rawEmail = smtpEmail || (addrType === "EX" ? "" : (candidates.find(Boolean) ?? ""));
  const senderEmail = rawEmail.startsWith("/O=") || rawEmail.startsWith("/o=") ? "" : rawEmail;
  if (senderName && senderEmail && !senderName.includes(senderEmail)) {
    return `${senderName} <${senderEmail}>`;
  }
  return senderName || senderEmail;
}

function isReadLimitError(err: unknown): boolean {
  return (
    err instanceof VellumError &&
    typeof err.details === "object" &&
    err.details !== null &&
    (err.details as { reason?: unknown }).reason === "read_limit"
  );
}

/** Parses an Outlook `.msg` OLE2 CFBF message into `ParsedEmail` (#734, #804, #1286, #1290, #1483). */
export function parseMsgBytes(
  bytes: Uint8Array,
  fileName: string,
  stripHtmlToText?: (html: string) => string,
  options?: MsgCfbfOptions,
): ParsedEmail {
  try {
    const doc = parseMsgCfbf(bytes, options);
    const propsRaw = readPropsRaw(doc);
    const ansiCharset = readCodepage(propsRaw);
    const warnings = new Set<string>();
    const top = readTopLevelProps(doc, ansiCharset, warnings);
    const { props } = top;
    const from = resolveMsgSender(props);
    const cc = props.get("0E03") ?? "";
    const bcc = props.get("0E02") ?? "";
    const bodyText = resolveMsgBodyText(top, ansiCharset, warnings, stripHtmlToText);
    const attachments = readAttachments(doc, ansiCharset, warnings);
    return {
      format: "msg",
      subject: props.get("0037") || fileName,
      from,
      to: props.get("0E04") ?? "",
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      date: readFiletimeDate(propsRaw),
      bodyText,
      attachments,
      ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
    };
  } catch (err) {
    const warning = isReadLimitError(err) ? EMAIL_WARNINGS.msgReadLimit : EMAIL_WARNINGS.msgCorrupt;
    return {
      format: "msg",
      subject: fileName,
      from: "(Outlook MSG CFBF container)",
      to: "",
      date: "",
      bodyText: isReadLimitError(err)
        ? "Outlook .msg container exceeded the read limit and could not be fully parsed."
        : "Outlook .msg binary container is corrupted or invalid and could not be parsed.",
      attachments: [],
      warnings: [warning],
    };
  }
}
