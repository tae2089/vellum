import { formatPageNumber } from "./docx-header-footer.js";
import type { DocxLayoutPage } from "./docx-layout-types.js";
import type { DocxParagraph, DocxParsedDocument } from "./docx-types.js";

type Entry = { page: number; text: string };
export type Fields = { section: number; count: number; styles: Map<string, Entry[]> };
const references = new WeakMap<DocxLayoutPage, DocxParagraph[]>();

export function rememberStyle(page: DocxLayoutPage, block: DocxParagraph) {
  if (!block.styleId && !block.headingLevel) return;
  const items = references.get(page) ?? [];
  if (items.at(-1) !== block) items.push(block);
  references.set(page, items);
}

function key(text: string) {
  return text.toLowerCase().replace(/\s/g, "");
}

function hasFields(value: unknown) {
  return typeof value === "string" && /\uE000(?:STYLE:|SECTION)/.test(value);
}
function usesPageFields(doc: DocxParsedDocument, pages: DocxLayoutPage[]) {
  const sets = new Set([doc.headers, doc.footers]);
  if (hasFields(doc.headerText) || hasFields(doc.footerText)) return true;
  for (const page of pages) {
    sets.add(page.pageSetup?.headers);
    sets.add(page.pageSetup?.footers);
  }
  for (const set of sets) if (set && Object.values(set).some(hasFields)) return true;
  return false;
}
export function indexPageFields(pages: DocxLayoutPage[], doc: DocxParsedDocument) {
  if (!usesPageFields(doc, pages)) {
    for (const page of pages) references.delete(page);
    return;
  }
  const styles = new Map<string, Entry[]>();
  let group: Fields = { section: 0, count: 0, styles };
  for (const page of pages) {
    if (!group.section || page.sectionPageNumber === 1)
      group = { section: group.section + 1, count: 0, styles };
    group.count++;
    page.fields = group;
    indexStyles(styles, page);
    references.delete(page);
  }
}

function indexStyles(styles: Fields["styles"], page: DocxLayoutPage) {
  for (const block of references.get(page) ?? []) {
    const names = new Set([
      key(block.styleId ?? ""),
      block.headingLevel ? `heading${block.headingLevel}` : "",
    ]);
    const entry = { page: page.pageIndex, text: block.runs.map((r) => r.text).join("") };
    for (const name of names) {
      if (!name) continue;
      const list = styles.get(name) ?? [];
      list.push(entry);
      styles.set(name, list);
    }
  }
}

function styleText(list: Entry[], page: number) {
  let low = 0,
    high = list.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (list[mid].page < page) low = mid + 1;
    else high = mid;
  }
  return (list[low]?.page === page ? list[low] : (list[low - 1] ?? list[0]))?.text ?? "";
}

export function resolvePageFields(text: string, page: DocxLayoutPage) {
  const context = page.fields;
  if (!context) return text;
  return text.replace(/\uE000(SECTIONPAGES|SECTION|STYLE:[^\uE001]*)\uE001/g, (_, tag: string) => {
    if (tag === "SECTION") return formatPageNumber(context.section);
    if (tag === "SECTIONPAGES") return formatPageNumber(context.count);
    return styleText(context.styles.get(key(tag.slice(6))) ?? [], page.pageIndex);
  });
}
