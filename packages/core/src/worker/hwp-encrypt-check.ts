import { isCfbfMagic, parseCfbf } from "../adapters/cfbf-reader.js";
import { isZipBuffer, listZipEntries } from "../adapters/office-zip.js";
import { zlibInflateRawSync } from "../pdf-flate-inflate.js";

const HWP5_MAGIC = "HWP Document File";
const HWP5_ENCRYPTED_FLAG = 0x02;
const ZIP_LFH_SIGNATURE = 0x04034b50;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

/** Third-party @rhwp/core throws opaque Error/string messages without typed codes. */
export function isHwpPasswordError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (code === "INVALID_PASSWORD" || code === "PASSWORD_REQUIRED") return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("비밀번호") || msg.toLowerCase().includes("password");
}

function isEncryptedHwp5(bytes: Uint8Array): boolean {
  const doc = parseCfbf(bytes);
  const headerEntry = doc.entries.find(
    (e) => e.type === 2 && !e.path.includes("/") && e.name === "FileHeader",
  );
  if (!headerEntry || headerEntry.size < 40) return false;
  const header = doc.readStream(headerEntry);
  if (header.byteLength < 40) return false;
  for (let i = 0; i < HWP5_MAGIC.length; i++) {
    if (header[i] !== HWP5_MAGIC.charCodeAt(i)) return false;
  }
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return (dv.getUint32(36, true) & HWP5_ENCRYPTED_FLAG) !== 0;
}

function isEncryptedHwpx(bytes: Uint8Array): boolean {
  const entry = listZipEntries(bytes).find((e) => e.name.toLowerCase() === "meta-inf/manifest.xml");
  if (!entry || entry.compressedSize > MAX_MANIFEST_BYTES) return false;
  if (entry.uncompressedSize > MAX_MANIFEST_BYTES) return false;
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > bytes.byteLength) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(offset, true) !== ZIP_LFH_SIGNATURE) return false;
  const nameLen = dv.getUint16(offset + 26, true);
  const extraLen = dv.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) return false;
  const raw = bytes.subarray(dataStart, dataEnd);
  const payload =
    entry.method === 0
      ? raw
      : entry.method === 8
        ? zlibInflateRawSync(raw, MAX_MANIFEST_BYTES)
        : null;
  if (!payload) return false;
  const xml = utf8Decoder.decode(payload);
  return /<(?:[a-z0-9_-]+:)?encryption-data\b/i.test(xml);
}

/**
 * Structurally checks HWP 5.0 (`FileHeader` flags bit 1) and HWPX (`META-INF/manifest.xml`
 * `<encryption-data>`) encryption markers without relying on localized error strings.
 */
export function isEncryptedHwpBytes(bytes: Uint8Array): boolean {
  try {
    if (isCfbfMagic(bytes)) return isEncryptedHwp5(bytes);
    if (isZipBuffer(bytes)) return isEncryptedHwpx(bytes);
  } catch {
    // Let rhwp surface structural errors for malformed/truncated inputs.
  }
  return false;
}
