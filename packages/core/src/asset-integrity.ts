import { VellumError } from "./errors.js";
import { bytesToHex } from "./pdf-crypto.js";
import { sha256Bytes } from "./pdf-sha.js";

export type AssetIntegrityMap = Readonly<Record<string, string | undefined>>;

/** Compare the exact runtime bytes with a SHA-256 hex digest (#901, #1159). */
export function verifyAssetSha256(
  bytes: Uint8Array,
  expectedHash: string | undefined,
  assetName: string,
): void {
  if (expectedHash === undefined) return;
  const expected =
    typeof expectedHash === "string"
      ? expectedHash
          .trim()
          .toLowerCase()
          .replace(/^sha256[-:]/, "")
      : "";
  if (
    !/^[0-9a-f]{64}$/.test(expected) ||
    bytesToHex(sha256Bytes(bytes)).toLowerCase() !== expected
  ) {
    throw new VellumError("WASM_LOAD_FAILED", `Integrity mismatch for ${assetName}.`);
  }
}

/** A configured digest makes the corresponding fetch mandatory. */
export async function verifiedAsset(
  base: string,
  name: string,
  digest: string,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const response = await fetch(`${base}/${name}`);
    if (!response.ok) {
      throw new VellumError("WASM_LOAD_FAILED", `HTTP ${response.status} while fetching ${name}.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    verifyAssetSha256(bytes, digest, name);
    return bytes;
  } catch (error) {
    if (error instanceof VellumError) throw error;
    throw new VellumError("WASM_LOAD_FAILED", `Could not verify ${name}.`, { cause: error });
  }
}
