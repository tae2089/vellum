import { renderBarcodePage, type StampBox } from "./barcode-page-fixture";

type Kind = "qr" | "code128";
type Verdict = "match" | "unreadable" | "mismatch";
type Decoder = typeof import("@zxing/library");

// Decode only the rendered pixels. The format-specific readers do not log
// failed attempts like MultiFormatReader does for a blank page.
function check(
  decoder: Decoder,
  kind: Kind,
  gray: Uint8ClampedArray,
  width: number,
  height: number,
  expected: string,
): Verdict {
  const {
    BarcodeFormat,
    BinaryBitmap,
    Code128Reader,
    HybridBinarizer,
    QRCodeReader,
    RGBLuminanceSource,
  } = decoder;
  const format = kind === "qr" ? BarcodeFormat.QR_CODE : BarcodeFormat.CODE_128;
  const reader = kind === "qr" ? new QRCodeReader() : new Code128Reader();
  const source = new RGBLuminanceSource(gray, width, height);
  const image = new BinaryBitmap(new HybridBinarizer(source));
  try {
    const result = reader.decode(image);
    return result.getBarcodeFormat() === format && result.getText() === expected
      ? "match"
      : "mismatch";
  } catch {
    return "unreadable";
  }
}

// The test supplies the local UMD build only to this page. Keep identifiers,
// pixels, and raw exceptions out of Playwright arguments and return values.
export async function inspectSheet(apiUrl: string, kind: Kind, box?: StampBox) {
  const decoder: Decoder = Reflect.get(window, "ZXing");
  const expected = kind === "qr" ? "LQ-187254" : "LC-156937";
  const { width, height, pixels } = await renderBarcodePage(apiUrl, kind, expected, box);
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0; i < gray.length; i++) {
    const offset = 4 * i;
    gray[i] = (pixels[offset] + 2 * pixels[offset + 1] + pixels[offset + 2]) / 4;
  }
  const blank = new Uint8ClampedArray(gray.length).fill(255);
  return {
    saved: check(decoder, kind, gray, width, height, expected),
    blank: check(decoder, kind, blank, width, height, expected),
    changed: check(decoder, kind, gray, width, height, expected.toLowerCase()),
  };
}
