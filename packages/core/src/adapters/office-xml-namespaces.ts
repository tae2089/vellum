const transitional = "http://schemas.openxmlformats.org";
const strict = "http://purl.oclc.org/ooxml";
const ms = "http://schemas.microsoft.com/office";

// SpreadsheetML's main elements are already matched independent of prefix. The entries
// here cover part types and attributes whose legacy readers require a conventional QName.
const core = [
  ["w", "wordprocessingml", "main"],
  ["p", "presentationml", "main"],
  ["a", "drawingml", "main"],
  ["c", "drawingml", "chart"],
  ["cdr", "drawingml", "chartDrawing"],
  ["xdr", "drawingml", "spreadsheetDrawing"],
  ["wp", "drawingml", "wordprocessingDrawing"],
  ["dgm", "drawingml", "diagram"],
  ["pic", "drawingml", "picture"],
  ["r", "officeDocument", "relationships"],
  ["m", "officeDocument", "math"],
] as const;

const extensions = [
  [`${transitional}/markup-compatibility/2006`, "mc"],
  [`${ms}/word/2010/wordml`, "w14"],
  [`${ms}/word/2012/wordml`, "w15"],
  [`${ms}/word/2010/wordprocessingShape`, "wps"],
  [`${ms}/word/2010/wordprocessingGroup`, "wpg"],
  [`${ms}/word/2010/wordprocessingDrawing`, "wp14"],
  [`${ms}/drawing/2010/main`, "a14"],
  [`${ms}/drawing/2007/8/2/chart`, "c14"],
  [`${ms}/drawing/2012/chart`, "c15"],
  [`${ms}/spreadsheetml/2009/9/main`, "x14"],
  [`${ms}/spreadsheetml/2009/9/ac`, "x14ac"],
  [`${ms}/excel/2006/main`, "xm"],
  [`${ms}/spreadsheetml/2017/richdata`, "xlrd"],
  ["urn:schemas-microsoft-com:vml", "v"],
  ["urn:schemas-microsoft-com:office:office", "o"],
  ["urn:schemas-microsoft-com:office:excel", "x"],
] as const;

const prefixes = new Map<string, string>(extensions);
for (const [prefix, format, role] of core) {
  prefixes.set(`${transitional}/${format}/2006/${role}`, prefix);
  prefixes.set(`${strict}/${format}/${role}`, prefix);
}

export function officeNamespacePrefix(uri: string): string | undefined {
  return prefixes.get(uri);
}
