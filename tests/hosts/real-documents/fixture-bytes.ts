import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export function verifyFixtureDigest(
  { id, sha256 }: { id: string; sha256: string },
  bytes: Uint8Array,
): void {
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`${id}: fixture checksum mismatch`);
  }
}

export async function readVerifiedFixture(fixture: {
  id: string;
  file: string;
  sha256: string;
}): Promise<Buffer> {
  const bytes = await readFile(resolve("tests/fixtures", fixture.file));
  verifyFixtureDigest(fixture, bytes);
  return bytes;
}
