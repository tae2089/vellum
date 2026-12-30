import { sanitizeDisplayName } from "./display-name-policy.js";
import type { VellumUiMessages } from "./i18n.js";
import type { DocumentInfo } from "./types.js";

/** Stable SDK messages for partial imports. Keep document contents out of warnings. */
export const documentWarnings = {
  pptxEffects:
    "Some PPTX shape effects such as shadows, glow, reflection or soft edges are not displayed.",
  pptxAutoNum: "Some PPTX list number formats are not supported and are shown as Arabic numbers.",
  pptxPreset: "Some PPTX shapes use unsupported presets and are shown as rectangles.",
  pptxUnsupportedMedia:
    "This presentation contains video or audio that cannot be played in the viewer.",
  docxPictureBullet: "DOCX picture bullets are not supported and are shown as ordinary bullets.",
  officeNoVisiblePages: "This Office document has no visible pages to display or print.",
  xlsxConnector: "Sheet contains an unsupported connector drawing object.",
  xlsxSmartArt:
    "SmartArt diagrams are not supported and are shown as placeholders in this workbook.",
  xlsxSheetBackground: "A worksheet background picture could not be displayed.",
  xlsxInCellImage:
    "Some pictures placed in worksheet cells are not supported and are not displayed.",
  xlsxFrozenPanes:
    "Frozen panes are not supported. Frozen rows and columns scroll with the rest of the sheet.",
  xlsxCanvasClamped: "XLSX rendering resolution was reduced to stay within the canvas size limit.",
  xlsxPrintAreaOmitted: "Some XLSX print areas could not be displayed or printed in full.",
  xlsxHeaderFooter: "Pictures in XLSX print headers and footers are not printed.",
  xlsxPrintArea: "An invalid XLSX print area was ignored.",
  omittedPageLinks:
    "Some links were omitted from the extracted copy because their destination pages were not selected.",
  fontIntegrity:
    "Some custom fonts could not be verified and were skipped. A substitute may be used or text may be missing.",
  fontIntegrityFallback:
    "Some custom fonts could not be verified. A verified substitute was selected.",
  pdfMissingFont: "No substitute is available for the PDF font “{font}”. Some text may be missing.",
  dicomMetadata: "Some DICOM metadata could not be read.",
  dicomFrameCount: "The number of DICOM frames differs from the declared count.",
  ifcEntity: "An IFC entity could not be read completely. Some model data may be missing.",
  emailDepth: "Some email parts were skipped because the MIME nesting limit was exceeded.",
  emailIncomplete: "Some email parts may be missing because the multipart message is incomplete.",
  imageFirstFrame:
    "Only the first frame of this animated image is shown. The remaining frames are not displayed.",
  tiffTiles: "Some TIFF tiles are missing or incomplete.",
  tiffPages: "Some TIFF pages may be missing because the page list is incomplete.",
  tiffJpeg: "Some TIFF pages use unsupported JPEG compression.",
  tiffCompression: "Some TIFF pages use unsupported compression.",
  gltfGeometry: "Some glTF geometry was skipped because the mesh data is incomplete.",
  gltfImages: "The glTF model references external images that are unavailable.",
} as const;

/** Keep loader diagnostics private. A new array signals newly discovered HWP warnings. */
export function appendFontWarnings(info: DocumentInfo, warnings?: readonly string[]): void {
  if (!warnings?.length) return;
  const additions = new Set<string>();
  for (const warning of warnings) {
    if (
      warning !== documentWarnings.fontIntegrity &&
      warning !== documentWarnings.fontIntegrityFallback
    )
      continue;
    if (!info.warnings?.includes(warning)) additions.add(warning);
  }
  if (additions.size) info.warnings = [...(info.warnings ?? []), ...additions];
}

const [fontPrefix, fontSuffix] = documentWarnings.pdfMissingFont.split("{font}");

const warningSlots = /\{([a-zA-Z]+)\}/g;
const numericSlot = /^[nd][A-Z]/;
const decimal = String.raw`-?(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|Infinity)|NaN`;
const maxWarningLength = 4096;

function escapeWarningLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a stable English warning; never evaluate document content as a pattern or template. */
export function makeWarningTemplateMatcher(template: string) {
  const parts = template.split(warningSlots);
  const names = parts.filter((_, index) => index % 2 === 1);
  const freeText = names.filter((name) => !numericSlot.test(name) && name !== "format");
  const pattern = (text: string) =>
    new RegExp(
      `^${parts
        .map((part, i) => {
          if (i % 2 === 0) return escapeWarningLiteral(part);
          if (numericSlot.test(part)) return part.startsWith("n") ? "(\\d+)" : `(${decimal})`;
          if (part === "format") return "(DOCX|PPTX|XLSX)";
          return `(${text})`;
        })
        .join("")}$`,
    );
  const reluctant = pattern(String.raw`[\s\S]*?`);
  // Legacy warnings do not escape quoted values. Refuse to guess if their boundary can move.
  const greedy = freeText.length > 1 ? pattern(String.raw`[\s\S]*`) : undefined;
  return (warning: string): ReadonlyMap<string, string> | undefined => {
    if (
      warning.length > maxWarningLength ||
      !warning.startsWith(parts[0] ?? "") ||
      !warning.endsWith(parts.at(-1) ?? "")
    )
      return undefined;
    const match = reluctant.exec(warning);
    if (!match || match[0] !== warning) return undefined;
    const other = greedy?.exec(warning);
    if (other && match.some((value, index) => value !== other[index])) return undefined;
    return new Map(names.map((name, index) => [name, match[index + 1] ?? ""]));
  };
}

export function fillWarningTemplate(template: string, values: ReadonlyMap<string, string>): string {
  return template.replace(warningSlots, (whole, name: string) => values.get(name) ?? whole);
}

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
