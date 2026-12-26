import { sanitizeDisplayName } from "./display-name-policy.js";
import type { VellumUiMessages } from "./i18n.js";

/** Stable SDK messages for partial imports. Keep document contents out of warnings. */
export const documentWarnings = {
  pdfMissingFont: "No substitute is available for the PDF font “{font}”. Some text may be missing.",
  dicomMetadata: "Some DICOM metadata could not be read.",
  dicomFrameCount: "The number of DICOM frames differs from the declared count.",
  ifcEntity: "An IFC entity could not be read completely. Some model data may be missing.",
  emailDepth: "Some email parts were skipped because the MIME nesting limit was exceeded.",
  emailIncomplete: "Some email parts may be missing because the multipart message is incomplete.",
  tiffTiles: "Some TIFF tiles are missing or incomplete.",
  tiffPages: "Some TIFF pages may be missing because the page list is incomplete.",
  tiffJpeg: "Some TIFF pages use unsupported JPEG compression.",
  tiffCompression: "Some TIFF pages use unsupported compression.",
  gltfGeometry: "Some glTF geometry was skipped because the mesh data is incomplete.",
  gltfImages: "The glTF model references external images that are unavailable.",
} as const;

const [fontPrefix, fontSuffix] = documentWarnings.pdfMissingFont.split("{font}");

/** Include only the missing face name, never sample text, paths or fetch errors. */
export function missingPdfFontWarning(name: string): string {
  return fontPrefix + sanitizeDisplayName(name.trim() || "?") + fontSuffix;
}

/** Localize the SDK warning without changing DocumentInfo.warnings or its string[] contract. */
export function formatPdfFontWarning(
  warning: string,
  messages: VellumUiMessages,
): string | undefined {
  if (!warning.startsWith(fontPrefix) || !warning.endsWith(fontSuffix)) return undefined;
  const name = warning.slice(fontPrefix.length, -fontSuffix.length);
  const template = messages.documentWarningMessages?.[documentWarnings.pdfMissingFont];
  return template?.replace("{font}", () => name) ?? warning;
}
