/** One fallback stack for XLSX layout, drawing, and the text layer. */
export function xlsxViewerFontStack(fontFamily?: string): string {
  return fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";
}
