export function isPdfWhitespace(byte: number | undefined): boolean {
  return (
    byte === 0x20 ||
    byte === 0x09 ||
    byte === 0x0a ||
    byte === 0x0d ||
    byte === 0x0c ||
    byte === 0x00
  );
}

export function skipPdfLiteral(bytes: Uint8Array, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < bytes.length && depth > 0) {
    const b = bytes[i];
    if (b === 0x5c) {
      i += 2;
      continue;
    }
    if (b === 0x28) depth += 1;
    else if (b === 0x29) depth -= 1;
    i += 1;
  }
  return i;
}

function skipDictionaryValue(bytes: Uint8Array, start: number) {
  if (bytes[start] === 0x25) return skipPdfComment(bytes, start);
  if (bytes[start] === 0x28) return skipPdfLiteral(bytes, start);
  if (bytes[start] !== 0x3c) return start + 1;
  if (bytes[start + 1] === 0x3c) return start + 2;
  const end = bytes.indexOf(0x3e, start + 1);
  return end < 0 ? bytes.length : end + 1;
}

function skipPdfComment(bytes: Uint8Array, startIdx: number): number {
  let i = startIdx + 1;
  while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) {
    i += 1;
  }
  return i;
}

/**
 * Finds the byte index immediately AFTER the matching `>>` of a PDF dictionary starting
 * at `startIdx`, skipping literal strings, hex strings, and comments.
 * Returns `-1` if no top-level dictionary is present at the next non-whitespace token.
 */
export function findDictionaryEnd(bytes: Uint8Array, startIdx: number): number {
  let i = skipSpaceOrComments(bytes, startIdx);
  if (bytes[i] !== 0x3c || bytes[i + 1] !== 0x3c) return -1;

  let depth = 1;
  i += 2;
  while (i < bytes.length && depth > 0) {
    const b = bytes[i];
    if (b === 0x3c && bytes[i + 1] === 0x3c) {
      depth += 1;
      i += 2;
      continue;
    }
    if (b === 0x3e && bytes[i + 1] === 0x3e) {
      depth -= 1;
      i += 2;
      continue;
    }
    i = skipDictionaryValue(bytes, i);
  }
  return depth === 0 ? i : -1;
}

export function skipSpaceOrComments(bytes: Uint8Array, offset: number): number {
  let i = offset;
  while (i < bytes.length) {
    if (bytes[i] === 0x25) i = skipPdfComment(bytes, i);
    else if (isPdfWhitespace(bytes[i])) i++;
    else break;
  }
  return i;
}

/** An indirect array can contain strings such as (endobj.txt) in a name tree. */
export function skipPdfArray(bytes: Uint8Array, start: number): number {
  let index = start + 1;
  let depth = 1;
  while (index < bytes.length && depth > 0) {
    if (bytes[index] === 0x5b) depth++;
    if (bytes[index] === 0x5d) depth--;
    index = skipDictionaryValue(bytes, index);
  }
  return index;
}
