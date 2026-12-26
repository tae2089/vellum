// The first two pages differ visually but have identical geometry. The other
// two are asymmetric so a missing or reversed intrinsic rotation is visible.
const pages = [
  {
    width: 320,
    height: 240,
    rotate: 0,
    marks: [
      "0.01 0.45 0.48 rg 36 32 186 176 re f",
      "0.98 0.71 0.15 rg 192 52 m 272 126 l 192 200 l 112 126 l h f",
      "0.06 0.21 0.29 rg 62 58 38 102 re f",
    ],
  },
  {
    width: 320,
    height: 240,
    rotate: 0,
    marks: [
      "0.88 0.23 0.16 rg 58 30 m 175 210 l 292 30 l h f",
      "0.48 0.12 0.33 rg 34 144 68 64 re f",
      "0.99 0.71 0.17 rg 170 52 66 18 re f",
    ],
  },
  {
    width: 360,
    height: 240,
    rotate: 90,
    marks: [
      "0.08 0.22 0.43 rg 36 32 74 76 re f",
      "0.15 0.50 0.72 rg 128 32 74 124 re f",
      "0.21 0.68 0.52 rg 220 32 104 176 re f",
    ],
  },
  {
    width: 240,
    height: 300,
    rotate: 270,
    marks: [
      "0.31 0.24 0.69 rg 34 58 m 196 34 l 202 222 l 80 268 l h f",
      "0.93 0.41 0.49 rg 68 124 78 96 re f",
      "0.99 0.75 0.21 rg 110 82 106 30 re f",
    ],
  },
];

function stream(commands: string[]) {
  // Include the separator in the payload for readers that concatenate streams.
  const data = ["q", ...commands, "Q", ""].join("\n");
  return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

export function losslessFixture(order: number[] = [1, 2, 3, 4]): Uint8Array {
  const unique = new Set(order);
  if (
    !order.length ||
    unique.size !== order.length ||
    order.some((id) => !Number.isInteger(id) || id < 1 || id > pages.length)
  ) {
    throw new RangeError("Expected distinct page numbers between 1 and 4");
  }

  // Physical object and stream order stays fixed across permutations. Only
  // /Kids determines reading order, including the equal-sized page swap.
  const physical = [...order].sort((a, b) => a - b);
  const kids = order.map((id) => `${3 + physical.indexOf(id)} 0 R`).join(" ");
  const firstBackground = 3 + physical.length;
  const firstMark = firstBackground + physical.length;
  const background = stream([
    "0.96 0.97 0.94 rg 0 0 360 300 re f",
    "0.14 0.20 0.28 rg 0 0 12 300 re f",
  ]);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${order.length} /Kids [${kids}] >>`,
    ...physical.map((id, index) => {
      const { width, height, rotate } = pages[id - 1];
      return (
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${rotate}` +
        ` /Resources << >> /Contents [${firstBackground + index} 0 R ${firstMark + index} 0 R] >>`
      );
    }),
    // Separate, reachable streams with byte-identical dictionaries and data.
    ...physical.map(() => background),
    ...physical.map((id) => stream(pages[id - 1].marks)),
    `<< /Padding (${"0".repeat(1024)}) >>`, // sole unreachable object
  ];

  // The document is entirely ASCII, so character and byte offsets coincide.
  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}`;
  pdf += `trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
