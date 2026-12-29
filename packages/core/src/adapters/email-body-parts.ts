export interface EmailBodyPart {
  text: string;
  isHtml: boolean;
  /** Zero-based indexes of preformatted lines within `text` (#2501). */
  monospaceLines?: readonly number[];
}

export interface JoinedEmailBody {
  bodyText: string;
  monospaceLines: number[];
}

function countLines(text: string): number {
  return text.split(/\r\n?|\n/).length;
}

/** Joins body parts with a blank line and shifts their preformatted line indexes to match. */
export function joinEmailBodyParts(parts: readonly EmailBodyPart[]): JoinedEmailBody {
  const firstVisible = parts.findIndex((part) => part.text.trim().length > 0);
  if (firstVisible < 0) return { bodyText: "", monospaceLines: [] };
  const visible = parts.slice(firstVisible);
  const joined = visible.map((part) => part.text).join("\n\n");
  // Indentation of a leading preformatted line aligns it with the lines below.
  const startsPreformatted = visible[0]?.monospaceLines?.[0] === 0;
  const text = startsPreformatted ? joined : joined.trimStart();
  let line = 1 - countLines(joined.slice(0, joined.length - text.length));
  const monospaceLines: number[] = [];
  for (const part of visible) {
    for (const index of part.monospaceLines ?? []) monospaceLines.push(line + index);
    line += countLines(part.text) + 1;
  }
  return { bodyText: text.trimEnd(), monospaceLines };
}

/** The decoded bytes of an attachment, kept beside it so it can be downloaded (#3482). */
export const attachmentBytes = new WeakMap<object, Uint8Array>();

/** Lazy slice reader for streaming MSG/EML attachments so 1 GB+ payloads stay off RAM (#3989). */
export const attachmentLazyReaders = new WeakMap<object, () => Promise<Uint8Array | undefined>>();

/** The attachment, remembering its bytes. */
export function withBytes<T extends object>(attachment: T, bytes: Uint8Array): T {
  attachmentBytes.set(attachment, bytes);
  return attachment;
}

/** The attachment, remembering its lazy on-demand byte reader. */
export function withLazyReader<T extends object>(
  attachment: T,
  reader: () => Promise<Uint8Array | undefined>,
): T {
  attachmentLazyReaders.set(attachment, reader);
  return attachment;
}
