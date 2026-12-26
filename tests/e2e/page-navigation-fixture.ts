const sheets = [
  {
    title: "Project cover",
    caption: "A short brief for the design review.",
    color: "0.13 0.21 0.35",
    note: "Read the review packet for the proposed decision.",
  },
  {
    title: "Review map",
    caption: "Choose a section to visit, or open the online guide.",
    color: "0.05 0.32 0.53",
  },
  {
    title: "Working notes",
    caption: "Reviewers compared two layouts for the new guide.",
    color: "0.54 0.28 0.11",
    note: "The shorter version is easier to scan on a small display.",
  },
  {
    title: "Final decision",
    caption: "Use the shorter version for the next edition.",
    color: "0.02 0.37 0.32",
  },
];

const links = [
  { x: 40, label: "Open decision", action: "/Dest [10 0 R /Fit]" },
  { x: 204, label: "Open notes", action: "/Dest [8 0 R /Fit]" },
  { x: 368, label: "Online guide", action: "/A << /S /URI /URI (https://example.com/guide) >>" },
  { x: 40, label: "Back to map", action: "/A << /S /GoTo /D [6 0 R /Fit] >>" },
];

function content(sheetIndex: number, buttons: number[]) {
  const sheet = sheets[sheetIndex];
  const commands = [
    `${sheet.color} rg 0 194 560 166 re f`,
    "0.56 0.91 0.84 rg 40 319 22 4 re f",
    "1 g",
    `BT /F2 11 Tf 74 317 Td (${sheetIndex ? "REVIEW PACKET" : "PROJECT BRIEF"}) Tj ET`,
    `BT /F2 34 Tf 40 261 Td (${sheet.title}) Tj ET`,
    `BT /F1 15 Tf 40 224 Td (${sheet.caption}) Tj ET`,
    "0.93 0.96 0.97 rg 0 0 560 194 re f",
    "0.76 0.82 0.86 rg 40 60 480 1 re f",
    "0.24 0.34 0.41 rg BT /F2 10 Tf 40 33 Td (VELLUM   /   STUDIO) Tj ET",
    `BT /F1 11 Tf 474 33 Td (${sheetIndex ? `0${sheetIndex}  /  03` : "COVER"}) Tj ET`,
  ];
  if (sheet.note) {
    commands.push(
      "1 g 40 94 480 64 re f",
      `${sheet.color} rg 40 94 4 64 re f`,
      `BT /F1 15 Tf 60 121 Td (${sheet.note}) Tj ET`,
    );
  }
  for (const index of buttons) {
    const { x, label } = links[index];
    commands.push(
      `${sheet.color} rg ${x} 98 152 56 re f`,
      `1 g BT /F2 13 Tf ${x + 14} 121 Td (${label}) Tj ET`,
      `1 G 1.5 w ${x + 128} 131 m ${x + 133} 126 l ${x + 128} 121 l S`,
    );
  }
  const data = commands.join("\n");
  return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

/** One cover, or a three-page packet with direct, GoTo and HTTPS navigation. */
export function navigationPdf(kind: "base" | "append"): Uint8Array {
  const packet = kind === "append";
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${packet ? "/Outlines 16 0 R" : ""} >>`,
    packet
      ? "<< /Type /Pages /Count 3 /Kids [6 0 R 8 0 R 10 0 R] >>"
      : "<< /Type /Pages /Count 1 /Kids [6 0 R] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    packet
      ? "<< /Title (Review packet) /Author (Editorial Team) >>"
      : "<< /Title (Project brief) /Author (Vellum Studio) >>",
  ];
  // Page/content pairs use objects 6-11. Links 12-15 share their layout with the buttons.
  function page(sheetIndex: number, buttons: number[]) {
    const references = buttons.map((index) => `${12 + index} 0 R`);
    const annots = references.length ? `/Annots [${references.join(" ")}]` : "";
    const streamId = objects.length + 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 360] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R ${annots} >>`,
      content(sheetIndex, buttons),
    );
  }
  if (packet) {
    page(1, [0, 1, 2]);
    page(2, []);
    page(3, [3]);
    for (const { x, action } of links) {
      objects.push(
        `<< /Type /Annot /Subtype /Link /Rect [${x} 98 ${x + 152} 154] /Border [0 0 0] ${action} >>`,
      );
    }
    objects.push(
      "<< /Type /Outlines /First 17 0 R /Last 17 0 R /Count 1 >>",
      "<< /Title (Web review) /Parent 16 0 R /A << /S /URI /URI (https://example.com/review) >> >>",
    );
  } else {
    page(0, []);
  }
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}`;
  pdf += `trailer\n<< /Size ${rows.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
