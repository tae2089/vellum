import type { VellumUiMessages, ViewerState } from "@vellum-sdk/core";
import { html, nothing } from "lit";

const SPREADSHEET_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.oasis.opendocument.spreadsheet",
]);

/** The sheets of a workbook below the page, as a spreadsheet app shows them. */
export function renderSheetTabs(
  state: ViewerState | undefined,
  messages: VellumUiMessages,
  onGoToPage: (pageNumber: number) => void,
) {
  const document = state?.document;
  if (!document) return nothing;
  const lowerMime = document.mimeType.toLowerCase();
  const isSpreadsheet =
    SPREADSHEET_MIMES.has(lowerMime) ||
    lowerMime.includes("spreadsheet") ||
    document.pages.some((page) => page.xlsxFrozenPane !== undefined);
  if (!isSpreadsheet) return nothing;
  const sheets = document.outline.flatMap(({ title, pageIndex }) =>
    pageIndex === null ? [] : [{ title, pageIndex }],
  );
  if (sheets.length < 2) return nothing;
  const pageIndex = (state?.currentPage ?? 1) - 1;
  const current = sheets.filter((sheet) => sheet.pageIndex <= pageIndex).at(-1) ?? sheets[0];
  return html`
    <nav class="sheet-tabs" part="sheet-tabs" aria-label=${messages.sheets ?? nothing}>
      ${sheets.map(
        (sheet) => html`<button type="button" class="sheet-tab"
          aria-current=${sheet === current ? "true" : nothing}
          @click=${() => onGoToPage(sheet.pageIndex + 1)}>${sheet.title}</button>`,
      )}
    </nav>
  `;
}
