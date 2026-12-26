// Keep signature checks independent of the browser decoder so all source types
// and the standalone image adapter agree on the MIME type before decoding.
const png = [0x89, 0x50, 0x4e, 0x47];
const jpeg = [0xff, 0xd8, 0xff];
const gif = [0x47, 0x49, 0x46, 0x38];
const riff = [0x52, 0x49, 0x46, 0x46];
const webp = [0x57, 0x45, 0x42, 0x50];

function matches(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return (
    bytes.length >= offset + signature.length &&
    signature.every((value, i) => bytes[offset + i] === value)
  );
}

export function sniffImageMimeType(bytes: Uint8Array): string {
  if (matches(bytes, png)) return "image/png";
  if (matches(bytes, jpeg)) return "image/jpeg";
  // GIF87a or GIF89a
  if (matches(bytes, gif) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61)
    return "image/gif";
  if (matches(bytes, riff) && matches(bytes, webp, 8)) return "image/webp";
  return "";
}
