/** Returns the end of a line and the offset after its LF, CRLF, or CR terminator. */
export function scanTextLine(text: string, start: number): { end: number; next: number } {
  for (let end = start; end < text.length; end++) {
    const code = text.charCodeAt(end);
    if (code === 10) return { end, next: end + 1 };
    if (code === 13) {
      const isCrLf = text.charCodeAt(end + 1) === 10;
      return { end, next: end + (isCrLf ? 2 : 1) };
    }
  }
  return { end: text.length, next: text.length };
}
