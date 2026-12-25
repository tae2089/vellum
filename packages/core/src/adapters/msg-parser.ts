import { type CfbfDirEntry, type CfbfDocument, parseCfbf } from "./cfbf-reader.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./email-parser.js";

const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const SUBSTG_RE = /^__substg1\.0_([0-9A-Fa-f]{4})([0-9A-Fa-f]{4})$/;
const ATTACH_DIR_RE = /^__attach_version1\.0_#[0-9A-Fa-f]+$/i;
const EPOCH_DIFF_MS = 11_644_473_600_000;

function decodeMapiString(raw: Uint8Array, typeCode: string): string {
  const upper = typeCode.toUpperCase();
  const text = upper === "001F" ? utf16Decoder.decode(raw) : utf8Decoder.decode(raw);
  return text.replace(/\0+$/, "").trim();
}

function readTopLevelProps(doc: CfbfDocument): Map<string, string> {
  const props = new Map<string, string>();
  for (const entry of doc.entries) {
    if (entry.type !== 2 || entry.path.includes("/")) continue;
    const m = SUBSTG_RE.exec(entry.name);
    if (!m?.[1] || !m[2]) continue;
    const propId = m[1].toUpperCase();
    const typeCode = m[2].toUpperCase();
    if (typeCode !== "001F" && typeCode !== "001E") continue;
    if (props.has(propId) && typeCode === "001E") continue;
    const val = decodeMapiString(doc.readStream(entry), typeCode);
    if (val) props.set(propId, val);
  }
  return props;
}

function readFiletimeDate(doc: CfbfDocument): string {
  const propEntry = doc.entries.find(
    (e) =>
      e.type === 2 && !e.path.includes("/") && e.name.toLowerCase() === "__properties_version1.0",
  );
  if (!propEntry) return "";
  const raw = doc.readStream(propEntry);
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
  contentType: string;
  size: number;
}

function applyAttachmentProp(state: AttachmentState, doc: CfbfDocument, entry: CfbfDirEntry): void {
  const m = SUBSTG_RE.exec(entry.name);
  if (!m?.[1] || !m[2]) return;
  const propId = m[1].toUpperCase();
  const typeCode = m[2].toUpperCase();
  if (propId === "3701" && typeCode === "0102") {
    state.size = entry.size;
    return;
  }
  if (typeCode !== "001F" && typeCode !== "001E") return;
  const value = decodeMapiString(doc.readStream(entry), typeCode);
  if (propId === "3707") state.filename = value;
  else if (propId === "3704" && !state.filename) state.filename = value;
  else if (propId === "370E" && value) state.contentType = value;
}

function parseAttachmentGroup(
  doc: CfbfDocument,
  entries: readonly CfbfDirEntry[],
): ParsedEmailAttachment | null {
  const state: AttachmentState = {
    filename: "",
    contentType: "application/octet-stream",
    size: 0,
  };
  for (const entry of entries) applyAttachmentProp(state, doc, entry);
  return state.filename || state.size > 0
    ? {
        filename: state.filename || "attachment.bin",
        contentType: state.contentType,
        size: state.size,
      }
    : null;
}

function readAttachments(doc: CfbfDocument): ParsedEmailAttachment[] {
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
    const parsed = parseAttachmentGroup(doc, entries);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** Parses an Outlook `.msg` OLE2 CFBF message into `ParsedEmail` (#734). */
export function parseMsgBytes(
  bytes: Uint8Array,
  fileName: string,
  stripHtmlToText: (html: string) => string,
): ParsedEmail {
  try {
    const doc = parseCfbf(bytes);
    const props = readTopLevelProps(doc);
    const senderName = props.get("0C1A") ?? "";
    const senderEmail = props.get("0C1F") ?? props.get("0065") ?? props.get("5D01") ?? "";
    const from =
      senderName && senderEmail && !senderName.includes(senderEmail)
        ? `${senderName} <${senderEmail}>`
        : senderName || senderEmail;
    const plainBody = props.get("1000") ?? "";
    const htmlBody = props.get("1013") ?? "";
    const bodyText = plainBody || (htmlBody ? stripHtmlToText(htmlBody) : "");
    const cc = props.get("0E03") ?? "";
    const bcc = props.get("0E02") ?? "";
    return {
      format: "msg",
      subject: props.get("0037") || fileName,
      from,
      to: props.get("0E04") ?? "",
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      date: readFiletimeDate(doc),
      bodyText,
      attachments: readAttachments(doc),
    };
  } catch {
    return {
      format: "msg",
      subject: fileName,
      from: "(Outlook MSG CFBF container)",
      to: "",
      date: "",
      bodyText: "Outlook .msg binary container could not be parsed.",
      attachments: [],
    };
  }
}
