import { checkCodes, type PdfComplianceCheckCode } from "./compliance-summary.js";
import { attachmentDictionary, attachmentFields } from "./pdf-attachment-values.js";
import {
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  parseIndirectObjects,
} from "./pdf-object-parser.js";

/** Preserve the legacy findings while distinguishing unread input from a
 * genuinely absent feature. Inspect dictionary fields, never stream payloads. */
export function unavailableChecks(
  bytes: Uint8Array,
  objects = parseIndirectObjects(bytes),
): readonly PdfComplianceCheckCode[] {
  if (!objects.length || hasTrailerEncryptBytes(bytes)) return checkCodes;
  let filteredXml = false;
  for (const obj of objects) {
    if (!hasPdfByteToken(obj.bodyBytes, "/ObjStm") && !hasPdfByteToken(obj.bodyBytes, "/Filter"))
      continue;
    const fields = attachmentFields(attachmentDictionary(obj));
    if (fields.get("Type") === "/ObjStm") return checkCodes;
    if (fields.get("Type") !== "/Metadata" && fields.get("Subtype") !== "/XML") continue;
    const filter = fields.get("Filter");
    if (filter && filter !== "null" && filter !== "[]") filteredXml = true;
  }
  return filteredXml ? ["PDFA_XMP", "PDFA_ID"] : [];
}
