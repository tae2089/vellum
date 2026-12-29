const textDecoder = new TextDecoder();

export type DecodedPptxEnvelope =
  | { ok: true; presentation: Record<string, unknown> }
  | { ok: false; code: string; message: string };

/**
 * Decodes a `VPW1` binary frame produced by `_vellum_rs_parse_pptx_archive_bin`:
 * `b"VPW1" + u32 metaLen + UTF-8 JSON envelope (+ optional trailing media bytes)`.
 */
export function decodePptxArchiveBinary(bytes: Uint8Array): DecodedPptxEnvelope | null {
  if (bytes.byteLength < 8) return null;
  if (bytes[0] !== 0x56 || bytes[1] !== 0x50 || bytes[2] !== 0x57 || bytes[3] !== 0x31) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(4, true);
  const metaEnd = 8 + metaLen;
  if (metaEnd > bytes.byteLength) return null;

  const env = JSON.parse(textDecoder.decode(bytes.subarray(8, metaEnd))) as DecodedPptxEnvelope;
  if (!env.ok) return env;

  const media = new Map<string, Uint8Array>();
  env.presentation.media = media;
  return env;
}
