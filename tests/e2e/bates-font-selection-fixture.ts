import type { BatesStampOptions } from "../../packages/core/src/index.js";

export type FontLayout = "shared" | "direct" | "inherited";

export const batesFontOptions = {
  prefix: "REV-",
  digits: 3,
  fontSize: 14,
  marginPt: 32,
  colorRgb: [0.07, 0.24, 0.42],
} satisfies BatesStampOptions;

const pages = [
  ["Edition planning", "Choose the paper and page size.", "0.08 0.25 0.39"],
  ["Layout review", "Check the headings and captions.", "0.04 0.36 0.34"],
  ["Print approval", "Approve the final proof for print.", "0.36 0.22 0.42"],
];

function pageStream(index: number, layout: FontLayout) {
  const [heading, subtitle, color] = pages[index];
  const local = layout === "inherited" && index === pages.length - 1;
  const body = layout === "direct" ? "Body" : local ? "VBates3" : "VBates1";
  const caption = layout === "direct" ? "Caption" : local ? "VBates5" : "VBates2";
  const content = [
    `${color} rg 0 206 540 154 re f`,
    "0.60 0.92 0.82 rg 34 316 28 5 re f",
    "1 g",
    `BT /VBates 33 Tf 32 249 Td (${heading}) Tj ET`,
    `${color} rg`,
    `BT /${body} 22 Tf 32 150 Td (${subtitle}) Tj ET`,
    "0.86 0.90 0.92 rg 32 96 476 6 re f",
    `${color} rg 32 96 ${[159, 317, 476][index]} 6 re f`,
    `BT /${caption} 12 Tf 32 32 Td (STUDIO / 0${index + 1}) Tj ET`,
  ].join("\n");
  return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

export function batesFontPdf(layout: FontLayout = "shared"): Uint8Array {
  const direct = layout === "direct";
  const existing = "/VBates 3 0 R /VBates1 4 0 R /VBates2 5 0 R";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "", // Filled after assigning the page object numbers.
    ...["Helvetica-Bold", "Times-Roman", "Courier"].map(
      (font) => `<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`,
    ),
  ];
  if (!direct) objects.push(`<< ${existing} >>`);
  if (layout === "shared") objects.push("<< /Font 6 0 R >>");
  const kids = pages.map((_, i) => {
    const page = objects.length + 1;
    let resources = "";
    if (direct) {
      resources = "/Resources << /Font << /VBates 3 0 R /Body 4 0 R /Caption 5 0 R >> >>";
    } else if (layout === "shared") {
      resources = "/Resources 7 0 R";
    } else if (i === pages.length - 1) {
      // The last page overrides the inherited resources. Only it uses VBates3.
      resources = `/Resources << /Font << ${existing} /VBates3 4 0 R /VBates5 5 0 R >> >>`;
    }
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] ${resources} /Contents ${page + 1} 0 R >>`,
      pageStream(i, layout),
    );
    return `${page} 0 R`;
  });
  const inherited = layout === "inherited" ? "/Resources << /Font 6 0 R >>" : "";
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] ${inherited} >>`;

  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
