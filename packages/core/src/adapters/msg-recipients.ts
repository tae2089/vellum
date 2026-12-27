import type { CfbfDirEntry, CfbfDocument } from "./cfbf-reader.js";
import { EMAIL_WARNINGS, MAX_MSG_PROPERTY_CHARS } from "./email-limits.js";
import { decodeMapiString, isReadLimitError, SUBSTG_RE } from "./msg-properties.js";

const RECIPIENT_DIR_RE = /^__recip_version1\.0_#([0-9A-F]{8})$/i;
const RECIPIENT_TYPE_TAG = 0x0c150003;
/** Property streams of recipient storages have an 8-byte header (MS-OXMSG §2.4.1). */
const RECIPIENT_PROPS_HEADER_BYTES = 8;

type RecipientField = "to" | "cc" | "bcc";
export type MsgRecipientFields = Record<RecipientField, string>;

const FIELD_BY_TYPE: Readonly<Record<number, RecipientField>> = { 1: "to", 2: "cc", 3: "bcc" };

function groupRecipientStreams(doc: CfbfDocument): CfbfDirEntry[][] {
  const groups = new Map<number, CfbfDirEntry[]>();
  for (const entry of doc.entries) {
    if (entry.type !== 2) continue;
    const [folder = "", ...rest] = entry.path.split("/");
    const index = RECIPIENT_DIR_RE.exec(folder)?.[1];
    if (!index || rest.length !== 1) continue;
    const key = Number.parseInt(index, 16);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([, entries]) => entries);
}

function readRecipientField(
  doc: CfbfDocument,
  entries: readonly CfbfDirEntry[],
): RecipientField | undefined {
  const stream = entries.find((e) => e.name.toLowerCase() === "__properties_version1.0");
  if (!stream) return undefined;
  const raw = doc.readStream(stream);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let off = RECIPIENT_PROPS_HEADER_BYTES; off + 16 <= raw.byteLength; off += 16) {
    if (view.getUint32(off, true) !== RECIPIENT_TYPE_TAG) continue;
    // Higher bits are delivery flags (MS-OXOMSG §2.2.3.1).
    return FIELD_BY_TYPE[view.getUint32(off + 8, true) & 0xf];
  }
  return undefined;
}

function readRecipientStrings(
  doc: CfbfDocument,
  entries: readonly CfbfDirEntry[],
  ansiCharset: string,
  warnings: Set<string>,
): Map<string, string> {
  const props = new Map<string, string>();
  for (const entry of entries) {
    const match = SUBSTG_RE.exec(entry.name);
    const id = match?.[1]?.toUpperCase() ?? "";
    const type = match?.[2]?.toUpperCase() ?? "";
    if (!/^(?:3001|3003|39FE|5FF6)$/.test(id) || !/^001[EF]$/.test(type)) continue;
    if (props.has(id) && type === "001E") continue;
    const value = decodeMapiString(
      doc.readStream(entry),
      type,
      ansiCharset,
      MAX_MSG_PROPERTY_CHARS,
      () => warnings.add(EMAIL_WARNINGS.msgPropertyTruncated),
    );
    if (value) props.set(id, value);
  }
  return props;
}

function formatRecipient(props: ReadonlyMap<string, string>): string {
  const name = props.get("3001") ?? props.get("5FF6") ?? "";
  const address = [props.get("39FE"), props.get("3003")].find(
    (value) => value?.includes("@") && !value.startsWith("/"),
  );
  if (name && address && !name.includes(address)) return `${name} <${address}>`;
  return name || address || "";
}

/** Builds address lines from the recipient table for fields without a display property (#2529). */
export function readMsgRecipients(
  doc: CfbfDocument,
  display: MsgRecipientFields,
  ansiCharset: string,
  warnings: Set<string>,
): MsgRecipientFields {
  if (display.to && display.cc && display.bcc) return display;
  const found: Record<RecipientField, string[]> = { to: [], cc: [], bcc: [] };
  try {
    for (const entries of groupRecipientStreams(doc)) {
      const field = readRecipientField(doc, entries);
      if (!field || display[field]) continue;
      const text = formatRecipient(readRecipientStrings(doc, entries, ansiCharset, warnings));
      if (text) found[field].push(text);
    }
  } catch (err) {
    if (!isReadLimitError(err)) throw err;
    warnings.add(EMAIL_WARNINGS.msgReadLimit);
  }
  return {
    to: display.to || found.to.join("; "),
    cc: display.cc || found.cc.join("; "),
    bcc: display.bcc || found.bcc.join("; "),
  };
}
