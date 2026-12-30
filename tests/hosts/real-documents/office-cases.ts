interface OfficeCase {
  id: string;
  file: string;
  producer: string;
  sha256: string;
  format: "docx" | "xlsx";
}

export const officeRegressionCases: readonly OfficeCase[] = [
  {
    id: "docx-libreoffice-library",
    file: "library-writer.docx",
    producer: "LibreOfficeDev Writer 26.8.0.0.alpha0",
    sha256: "dc53581a3664fa553b099f02906bd881ae006d9e1b59cf3a6dec81a581872749",
    format: "docx",
  },
  {
    id: "docx-onlyoffice-library",
    file: "library-onlyoffice.docx",
    producer: "ONLYOFFICE Desktop Editors 10.0.0",
    sha256: "9ff88a4475ed59db09d6842f30b85418cc01a66ffe2e6703bdb1fdefaca4546e",
    format: "docx",
  },
  {
    id: "xlsx-libreoffice-library",
    file: "library-calc.xlsx",
    producer: "LibreOfficeDev Calc 26.8.0.0.alpha0",
    sha256: "2d27b18e40008334dd9a9aaa186b3d7be6d25bb6d93097504a86258adaf2426d",
    format: "xlsx",
  },
  {
    id: "xlsx-onlyoffice-library",
    file: "library-onlyoffice.xlsx",
    producer: "ONLYOFFICE Desktop Editors 10.0.0",
    sha256: "4534fcb7bc53bb37140c0ce219085a7e6449adc3897222134ff74cd32a8cbfb4",
    format: "xlsx",
  },
];
