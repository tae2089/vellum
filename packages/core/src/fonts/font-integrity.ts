export type FontIntegrity = Readonly<Record<string, string>>;

/** Only trust the host's allowlist, never a digest from the downloaded font manifest. */
export function fontDigest(policy: FontIntegrity, id: string): string | undefined {
  const value = Object.hasOwn(policy, id) ? policy[id] : undefined;
  if (typeof value !== "string") return;
  const digest = value
    .trim()
    .toLowerCase()
    .replace(/^sha256[-:]/, "");
  return /^[0-9a-f]{64}$/.test(digest) ? digest : undefined;
}

/** Check a private copy. A caller may still hold bytes returned by a previous load. */
export async function checkedFontBytes(bytes: Uint8Array, digest: string) {
  if (bytes.length === 0) return null;
  try {
    const copy = new Uint8Array(bytes);
    const hash = await globalThis.crypto.subtle.digest("SHA-256", copy);
    const hex = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
    return hex === digest ? copy : null;
  } catch {
    // Web Crypto can be unavailable outside a secure context.
    return null;
  }
}

/** Weight/style variants in the same verified set share one CSS family. */
export function verifiedFamilyNames(
  entries: Iterable<{ entry: { family: string; id: string } }>,
  policy: FontIntegrity,
) {
  const families = new Map<string, Set<string>>();
  for (const { entry } of entries) {
    const digests = families.get(entry.family) ?? new Set<string>();
    const digest = fontDigest(policy, entry.id);
    if (digest) digests.add(digest);
    families.set(entry.family, digests);
  }
  const names = new Map<string, string>();
  for (const [family, digests] of families) {
    names.set(family, `vellum-verified-${Array.from(digests).sort().join("-")}`);
  }
  return names;
}
