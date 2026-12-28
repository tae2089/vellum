import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"';

/** Arial 11pt without space around it: a line of 12.65pt, 55 to an A4 page with 1in margins. */
export const p = (text: string, pPr = "", rPr = "") =>
  `<w:p><w:pPr>${pPr}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${text ? `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${rPr}<w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>` : ""}</w:p>`;

export const fill = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => p(`${name}${i}`)).join("");

/** One paragraph of `count` lines. */
export const block = (name: string, count: number, pPr = "") => {
  const run = (xml: string) =>
    `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr>${xml}</w:r>`;
  const lines = Array.from({ length: count }, (_, i) => run(`<w:t>${name}${i}</w:t>`));
  return `<w:p><w:pPr>${pPr}<w:spacing w:before="0" w:after="0"/></w:pPr>${lines.join(run("<w:br/>"))}</w:p>`;
};

export const table = (rows: Array<[content: string, trPr?: string]>, tblPr = "", width = 6000) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/>${tblPr}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>${rows
    .map(
      ([content, trPr = ""]) =>
        `<w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr>`,
    )
    .join("")}</w:tbl>`;

interface Margins {
  top?: number;
  bottom?: number;
  header?: number;
  footer?: number;
}

export const section = (refs = "", m: Margins = {}) =>
  `<w:sectPr>${refs}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${m.top ?? 1440}" w:right="1440" w:bottom="${m.bottom ?? 1440}" w:left="1440" w:header="${m.header ?? 708}" w:footer="${m.footer ?? 708}" w:gutter="0"/></w:sectPr>`;

export const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
export const NEW_PAGE = "<w:pageBreakBefore/>";

export interface Extra {
  header?: string;
  footer?: string;
  styles?: string;
  settings?: string;
  margins?: Margins;
}

export async function lay(body: string, extra: Extra = {}) {
  const files: Record<string, string> = {};
  const rels: string[] = [];
  let refs = "";
  for (const [kind, tag] of [
    ["header", "hdr"],
    ["footer", "ftr"],
  ] as const) {
    const xml = extra[kind];
    if (xml === undefined) continue;
    files[`word/${kind}1.xml`] = `<w:${tag} ${NS}>${xml}</w:${tag}>`;
    rels.push(`<Relationship Id="${kind}" Type="x/${kind}" Target="${kind}1.xml"/>`);
    refs += `<w:${kind}Reference w:type="default" r:id="${kind}"/>`;
  }
  if (extra.styles) files["word/styles.xml"] = `<w:styles ${NS}>${extra.styles}</w:styles>`;
  if (extra.settings)
    files["word/settings.xml"] = `<w:settings ${NS}>${extra.settings}</w:settings>`;
  files["word/_rels/document.xml.rels"] = `<Relationships>${rels.join("")}</Relationships>`;
  files["word/document.xml"] =
    `<w:document ${NS}><w:body>${body}${section(refs, extra.margins)}</w:body></w:document>`;
  const encode = new TextEncoder();
  const zip = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: encode.encode(xml) })),
  );
  return layoutDocxDocument(await parseDocxArchive(zip, "word.docx"));
}

type Page = Awaited<ReturnType<typeof lay>>["pages"][number];

/** The lines of a page, those of its tables among them, from top to bottom. */
export const linesOf = (page: Page | undefined) =>
  [...(page?.lines ?? []), ...(page?.cells ?? []).flatMap((cell) => cell.lines)]
    .map((line) => ({ ...line, text: line.runs.map((run) => run.text).join("") }))
    .sort((a, b) => a.y - b.y);

/** What each page starts with, for the lines whose text starts with `name`. */
export const spread = (pages: Page[], name: string) =>
  pages.map((page) => linesOf(page).filter(({ text }) => text.startsWith(name)).length);

export const topOf = (page: Page | undefined, text: string) =>
  linesOf(page).find((line) => line.text === text)?.y ?? Number.NaN;
