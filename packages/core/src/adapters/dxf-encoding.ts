import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { type DxfCursor, nextDxfPair } from "./dxf-scanner.js";

const MAX_DXF_HEADER_SCAN_BYTES = 128 * 1024;

const CODEPAGE_MAP = new Map<string, string>([
  ["ANSI_874", "windows-874"],
  ["ANSI_932", "shift_jis"],
  ["ANSI_936", "gbk"],
  ["ANSI_949", "euc-kr"],
  ["ANSI_950", "big5"],
  ["ANSI_1250", "windows-1250"],
  ["ANSI_1251", "windows-1251"],
  ["ANSI_1252", "windows-1252"],
  ["ANSI_1253", "windows-1253"],
  ["ANSI_1254", "windows-1254"],
  ["ANSI_1255", "windows-1255"],
  ["ANSI_1256", "windows-1256"],
  ["ANSI_1257", "windows-1257"],
  ["ANSI_1258", "windows-1258"],
  ["ISO8859_1", "iso-8859-1"],
  ["ISO8859-1", "iso-8859-1"],
  ["ISO8859_2", "iso-8859-2"],
  ["ISO8859-2", "iso-8859-2"],
  ["ISO8859_5", "iso-8859-5"],
  ["ISO8859-5", "iso-8859-5"],
  ["ISO8859_7", "iso-8859-7"],
  ["ISO8859-7", "iso-8859-7"],
  ["ISO8859_8", "iso-8859-8"],
  ["ISO8859-8", "iso-8859-8"],
  ["ISO8859_9", "iso-8859-9"],
  ["ISO8859-9", "iso-8859-9"],
  ["UTF8", "utf-8"],
  ["UTF-8", "utf-8"],
  ["US_ASCII", "utf-8"],
  ["ASCII", "utf-8"],
  ["MAC_ROMAN", "macintosh"],
]);

function dxfHeaderText(bytes: Uint8Array, fileSize: number): string {
  const scanLength = Math.min(bytes.length, MAX_DXF_HEADER_SCAN_BYTES);
  const bomLength = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const text = decodeRawLatin1(bytes.subarray(bomLength, scanLength));
  if (scanLength >= fileSize) return text;
  // A bounded prefix can stop halfway through a header value.
  const lastEnd = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
  return text.slice(0, lastEnd + 1);
}

function findDxfHeader(cursor: DxfCursor): boolean {
  let expectsSectionName = false;
  while (nextDxfPair(cursor)) {
    if (cursor.code === 999) continue;
    const value = cursor.value.trim().toUpperCase();
    if (expectsSectionName && cursor.code === 2 && value === "HEADER") return true;
    expectsSectionName = cursor.code === 0 && value === "SECTION";
  }
  return false;
}

function readDxfHeaderEncoding(text: string): { version: number; codepage: string } {
  const cursor: DxfCursor = { text, pos: 0, len: text.length, code: 0, value: "", hasPeek: false };
  let version = 0;
  let codepage = "";
  let variable = "";
  if (!findDxfHeader(cursor)) return { version, codepage };
  while (nextDxfPair(cursor) && cursor.code !== 0) {
    if (cursor.code === 999) continue;
    const value = cursor.value.trim().toUpperCase();
    if (cursor.code === 9) {
      variable = value;
      continue;
    }
    if (variable === "$ACADVER" && cursor.code === 1 && version === 0) {
      version = Number(/^AC(\d{4})$/.exec(value)?.[1] ?? 0);
    } else if (variable === "$DWGCODEPAGE" && cursor.code === 3 && !codepage) {
      codepage = value;
    }
    variable = "";
  }
  return { version, codepage };
}

/** Creates a decoder for one DXF document, honoring AC1021+ UTF-8 and legacy HEADER codepages. */
export function createDxfTextDecoder(
  bytes: Uint8Array,
  fileSize = bytes.length,
): { decoder: TextDecoder; warnings: string[] } {
  const { version, codepage } = readDxfHeaderEncoding(dxfHeaderText(bytes, fileSize));
  const warnings: string[] = [];
  if (version < 1021 && codepage) {
    const charset = CODEPAGE_MAP.get(codepage);
    if (!charset) {
      warnings.push(`Unknown DXF $DWGCODEPAGE "${codepage}"; fell back to UTF-8.`);
    } else {
      try {
        return { decoder: new TextDecoder(charset, { fatal: false }), warnings };
      } catch {
        warnings.push(`Unsupported DXF codepage decoder "${charset}"; fell back to UTF-8.`);
      }
    }
  }
  return { decoder: new TextDecoder("utf-8", { fatal: false }), warnings };
}

export function decodeDxfBytes(bytes: Uint8Array): { text: string; warnings: string[] } {
  const { decoder, warnings } = createDxfTextDecoder(bytes);
  return { text: decoder.decode(bytes), warnings };
}
