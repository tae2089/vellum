function disk(x: number, y: number) {
  return [
    `${x + 20} ${y} m`,
    `${x + 20} ${y + 11} ${x + 11} ${y + 20} ${x} ${y + 20} c`,
    `${x - 11} ${y + 20} ${x - 20} ${y + 11} ${x - 20} ${y} c`,
    `${x - 20} ${y - 11} ${x - 11} ${y - 20} ${x} ${y - 20} c`,
    `${x + 11} ${y - 20} ${x + 20} ${y - 11} ${x + 20} ${y} c f`,
  ].join(" ");
}

function floorPlan(count: number) {
  const groups = [
    [85, 170].flatMap((x) =>
      [352, 430].map(
        (y) =>
          `0.06 0.52 0.56 rg ${x} ${y} 64 36 re f 0.08 0.31 0.35 rg ${x + 20} ${y - 20} 24 16 re f`,
      ),
    ),
    ["1 0.73 0.18 rg", disk(342, 445), disk(342, 360)],
    ["0.23 0.64 0.34 rg", disk(490, 445), disk(490, 360), "0.15 0.49 0.29 rg", disk(466, 402)],
  ];
  return [
    "0.05 0.23 0.25 rg 0 608 612 184 re f",
    "0.30 0.83 0.72 rg 52 728 38 5 re f",
    "BT /F1 12 Tf 52 697 Td (VELLUM    /    INTERIOR DESIGN) Tj ET",
    "1 g",
    "BT /F1 34 Tf 52 638 Td (Studio floor plan) Tj ET",
    "0.10 0.18 0.25 rg",
    "BT /F1 20 Tf 52 550 Td (Zone layout) Tj ET",
    `BT /F1 14 Tf 440 550 Td (${count} design layers) Tj ET`,
    "0.95 0.97 0.97 rg 54 298 504 206 re f",
    "0.31 0.45 0.47 RG 4 w 54 298 504 206 re S",
    "270 504 m 270 338 l S 414 504 m 414 338 l S",
    "0.10 0.18 0.25 rg",
    "BT /F1 14 Tf 112 264 Td (Workstations) Tj ET",
    "BT /F1 14 Tf 317 264 Td (Lighting) Tj ET",
    "BT /F1 14 Tf 462 264 Td (Garden) Tj ET",
    ...groups.slice(0, count).map((draw, i) => `/OC /L${i} BDC ${draw.join(" ")} EMC`),
  ].join("\n");
}

export function layerLimitPdf(count: number, repeat = 1): Buffer {
  return buildPlan(count, repeat);
}

type ArrayStorage = "direct" | "indirect" | "ocgs" | "on" | "off";

export function layerArrayPdf(storage: ArrayStorage, base: "ON" | "OFF" = "ON"): Buffer {
  return buildPlan(3, 1, { storage, base });
}

function buildPlan(
  count: number,
  repeat: number,
  arrays?: { storage: ArrayStorage; base: "ON" | "OFF" },
): Buffer {
  // The first encounter order deliberately differs from physical object order,
  // alphabetic order and the final occurrence order when each reference is repeated.
  const names = ["Workstations", "Lighting", "Garden"];
  const layers = Array.from({ length: count }, (_, i) => ({
    name: names[i] ?? `Plan detail ${String(i + 1).padStart(3, "0")}`,
    id: 6 + (i < 3 && count >= 3 ? [2, 0, 1][i] : i),
  }));
  const refs = layers.map(({ id }) => `${id} 0 R`);
  const ocgs = Array.from({ length: repeat }, (_, i) =>
    i % 2 ? refs.slice().reverse() : refs,
  ).flat();
  const properties = refs.slice(0, 3).map((ref, i) => `/L${i} ${ref}`);
  const arrayObjects: string[] = [];
  function layerArray(key: "ocgs" | "on" | "off", items: string[]) {
    const value = `[${items.join(" ")}]`;
    if (arrays?.storage !== "indirect" && arrays?.storage !== key) return value;
    const number = 5 + count + arrayObjects.push(value);
    return `${number} 0 R`;
  }
  const groups = layerArray("ocgs", ocgs);
  const on = arrays ? ` /ON ${layerArray("on", [refs[0], refs[2]])}` : "";
  const off = layerArray("off", refs.slice(1, 2));
  const content = floorPlan(count);
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs ${groups} /D << /BaseState /${arrays?.base ?? "ON"}${on} /OFF ${off} /Order [${refs.join(" ")}] >> >> >>`,
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> /Properties << ${properties.join(" ")} >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...layers.sort((a, b) => a.id - b.id).map(({ name }) => `<< /Type /OCG /Name (${name}) >>`),
    ...arrayObjects,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const start = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}
