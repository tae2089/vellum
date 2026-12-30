interface PdfRegressionCase {
  id: string;
  file: string;
  producer: string;
  sha256: string;
  pageCount: number;
  search: { text: string; pages: number[] };
}

export const pdfRegressionCases: PdfRegressionCase[] = [
  {
    id: "pdf-irs-form-8822",
    file: "irs-f8822.pdf",
    producer: "Adobe LiveCycle Designer ES 9.0",
    sha256: "200ec0db82a1f8ea0c37f5ffdad562926dfe26c1d537ff701755989ce4197be6",
    pageCount: 2,
    search: { text: "Old address", pages: [1] },
  },
  {
    id: "pdf-field-review-checklist",
    file: "field-review-checklist.pdf",
    producer: "LibreOfficeDev Writer/Web 26.8.0.0.alpha0",
    sha256: "bb3a75051b4c9f22653e185444c40a3d79be73dd8faa337efdc52bdcb2e78062",
    pageCount: 1,
    search: { text: "Cedar workbook notes", pages: [1] },
  },
];
