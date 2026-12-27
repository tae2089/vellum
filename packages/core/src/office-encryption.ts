import { isCfbfMagic, parseCfbf } from "./adapters/cfbf-reader.js";

/**
 * Whether the bytes are a password-protected OOXML file: an OLE2 container with
 * `EncryptionInfo` and `EncryptedPackage` streams at its root ([MS-OFFCRYPTO] 2.3.4).
 * A container too damaged to read is not reported as encrypted.
 */
export function isEncryptedOfficeFile(bytes: Uint8Array): boolean {
  if (!isCfbfMagic(bytes)) return false;
  try {
    const { entries } = parseCfbf(bytes);
    return ["EncryptionInfo", "EncryptedPackage"].every((name) =>
      entries.some((entry) => entry.path === name && entry.type === 2 && entry.size > 0),
    );
  } catch {
    return false;
  }
}
