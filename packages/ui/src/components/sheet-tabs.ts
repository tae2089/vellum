import type { VellumUiMessages, ViewerState } from "@vellum/core";
import { html, nothing } from "lit";

/** The sheets of a workbook below the page, as a spreadsheet app shows them. */
export function renderSheetTabs(
  state: ViewerState | undefined,
  messages: VellumUiMessages,
  onGoToPage: (pageNumber: number) => void,
) {
  const document = state?.document;
  if (!document?.mimeType.includes("spreadsheet")) return nothing;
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
