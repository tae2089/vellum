import { VellumError } from "./errors.js";
import { readClassicSource } from "./pdf-classic-xref.js";
import { rewritePdfEntries } from "./pdf-name-entries.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { removalCategory } from "./pdf-sanitize-dict.js";

const catalogKeys = new Set(["Metadata", "OutputIntents", "Lang", "MarkInfo"]);

export function rewriteArchiveEntries(text: string, catalogEntries: string[] | null) {
  let strippedActionsCount = 0;
  let strippedEncrypt = false;
  let lastScript = -1;
  const rewritten = rewritePdfEntries(
    text,
    ({ key, valueName, depth, start, valueStart }) => {
      if (key === "Encrypt") {
        if (text.startsWith("<<", valueStart) || /^\d+\s+\d+\s+R\b/.test(text.slice(valueStart))) {
          throw new VellumError(
            "PAGE_OPERATION_FAILED",
            "Cannot convert an encrypted PDF to PDF/A-2b.",
          );
        }
        strippedEncrypt = true;
        return "";
      }
      if (removalCategory(key, valueName) === "javascript") {
        lastScript = start;
        strippedActionsCount++;
        return key === "S" ? "/S /Null" : "";
      }
      // Only remove a containing action when a child was stripped. A sibling's
      // script must not remove an ordinary destination in the same dictionary.
      if ((key === "OpenAction" || key === "AA") && lastScript >= valueStart) {
        strippedActionsCount++;
        return "";
      }
      if (catalogEntries && depth === 1 && catalogKeys.has(key)) return "";
      return undefined;
    },
    catalogEntries?.join(" "),
  );
  return { text: rewritten, strippedActionsCount, strippedEncrypt };
}

function failed(): never {
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    "PDF/A output did not pass dictionary verification.",
  );
}

/** Check the serialized revision after all transforms, including PDF/A-3 attachments. */
export function verifyArchiveEntries(
  bytes: Uint8Array,
  metadataId: number,
  outputIntentId: number,
): void {
  const { fields, objects } = readClassicSource(bytes);
  const root = Number.parseInt(fields.get("Root") ?? "", 10);
  const expected = new Map([
    ["Metadata", `${metadataId} 0 R`],
    ["OutputIntents", `[${outputIntentId} 0 R]`],
  ]);
  const seen = new Set<string>();
  for (const obj of objects) {
    const split = splitObjectStream(obj.bodyBytes);
    const text = decodeRawLatin1(split ? obj.bodyBytes.subarray(0, split.dictEnd) : obj.bodyBytes);
    rewritePdfEntries(text, ({ key, valueName, depth, valueStart, end }) => {
      if (key === "Encrypt" || removalCategory(key, valueName) === "javascript") failed();
      if (obj.objectNumber !== root || depth !== 1 || !catalogKeys.has(key)) return;
      if (seen.has(key)) failed();
      seen.add(key);
      if (expected.has(key) && text.slice(valueStart, end) !== expected.get(key)) failed();
      return undefined;
    });
  }
  if (!seen.has("Metadata") || !seen.has("OutputIntents") || !seen.has("Lang")) failed();
}
