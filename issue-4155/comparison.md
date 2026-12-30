# PDF table extraction at quarter scale

Chromium opened the source PDFs with Vellum and PDFium. The exported CSV was generated through the public SDK from PDFium's measured glyph boxes. The original and quarter-scale PDFs produced the same respective input boxes on both builds.

## Before

```csv
01 ID,Name Kim
02,Lee
```

## After

```csv
ID,Name
01,Kim
02,Lee
```

The original-size PDF produced the same three CSV rows on both builds.
