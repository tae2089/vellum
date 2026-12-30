import { VellumError } from "../errors.js";
import type { CfbfDocument } from "./cfbf-reader.js";
import { decodeBytesWithCharset } from "./email-mime-decode.js";
import { cleanMsgTextWithStats } from "./msg-text.js";

const utf16Decoder = new TextDecoder("utf-16le", { fatal: false });

export const SUBSTG_RE = /^__substg1\.0_([0-9A-Fa-f]{4})([0-9A-Fa-f]{4})$/;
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
  1255: "windows-1255",
  1256: "windows-1256",
  1257: "windows-1257",
  1258: "windows-1258",
  28591: "iso-8859-1",
  28592: "iso-8859-2",
  20127: "utf-8",
  65001: "utf-8",
};

export function readPropsRaw(doc: CfbfDocument): Uint8Array | null {
  const propEntry = doc.entries.find(
    (e) =>
      e.type === 2 && !e.path.includes("/") && e.name.toLowerCase() === "__properties_version1.0",
  );
  return propEntry ? doc.readStream(propEntry) : null;
}

export function readCodepage(raw: Uint8Array | null): string {
  if (!raw) return "utf-8";
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let messageCharset: string | undefined;
  for (let off = 32; off + 16 <= raw.byteLength; off += 16) {
    const tag = view.getUint32(off, true);
    const id = tag >>> 16;
    const type = tag & 0xffff;
    if (type !== 0x0003) continue;
    const charset = CODEPAGE_MAP[view.getUint32(off + 8, true)];
    if (!charset) continue;
    // Prefer a recognized Internet codepage; otherwise use the message codepage.
    if (id === 0x3fde) return charset;
    if (id === 0x3ffd) messageCharset = charset;
  }
  return messageCharset ?? "utf-8";
}

export function decodeMapiString(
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

/** Date properties by priority: client submit time, then delivery time (#2527). */
const DATE_TAGS = [0x00390040, 0x0e060040];

function readFiletimeProperty(view: DataView, tag: number): string {
  // Top-level message __properties_version1.0 has a 32-byte header, then 16-byte property entries.
  for (let off = 32; off + 16 <= view.byteLength; off += 16) {
    if (view.getUint32(off, true) !== tag) continue;
    const ticks = view.getBigUint64(off + 8, true);
    if (ticks === 0n) continue;
    // The displayed date has second precision. Divide before converting to Number
    // so a fractional second just before the Unix epoch stays in the preceding second.
    const seconds = Number(ticks / 10_000_000n);
    return new Date(seconds * 1_000 - EPOCH_DIFF_MS).toUTCString();
  }
  return "";
}

export function readFiletimeDate(raw: Uint8Array | null): string {
  if (!raw) return "";
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (const tag of DATE_TAGS) {
    const date = readFiletimeProperty(view, tag);
    if (date) return date;
  }
  return "";
}

export function isReadLimitError(err: unknown): boolean {
  return (
    err instanceof VellumError &&
    typeof err.details === "object" &&
    err.details !== null &&
    (err.details as { reason?: unknown }).reason === "read_limit"
  );
}
