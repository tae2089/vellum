import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX run shading shows the foreground pattern over the background #2560", async ({
  page,
}, info) => {
  const canvas = await openTable(
    page,
    '<w:p><w:r><w:rPr><w:sz w:val="48"/><w:shd w:val="pct25" w:color="FF0000" w:fill="FFFF00"/></w:rPr><w:t>Patterned red on yellow</w:t></w:r></w:p>',
  );
  const [red, yellow] = await canvas.evaluate((el) => {
    const ctx = (el as HTMLCanvasElement).getContext("2d");
    const { width, height } = el as HTMLCanvasElement;
    const data = ctx?.getImageData(0, 0, width, height).data ?? [];
    let red = 0;
    let yellow = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 245 || data[i + 2] > 10) continue;
      if (data[i + 1] < 15) red++;
      if (data[i + 1] > 245) yellow++;
    }
    return [red, yellow];
  });
  expect(yellow).toBeGreaterThan(100);
  expect(red).toBeGreaterThan(100);
  expect(red).toBeLessThan(yellow);
  await captureTable(page, info, 2560);
});

test("DOCX uses solid text fill and renders a colored halo #2491", async ({ page }, info) => {
  const canvas = await openTable(
    page,
    '<w:p><w:r><w:rPr><w:sz w:val="96"/><w:color w:val="000000"/><w14:textFill><w14:solidFill><w14:srgbClr w14:val="DB1020"/></w14:solidFill></w14:textFill><w14:glow w14:rad="101600"><w14:srgbClr w14:val="00C000"/></w14:glow></w:rPr><w:t>Red letters, green glow</w:t></w:r></w:p>',
  );
  const [red, green] = await canvas.evaluate((el) => {
    const canvas = el as HTMLCanvasElement;
    const data =
      canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
    let red = 0;
    let green = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 185 && data[i + 1] < 65 && data[i + 2] < 85) red++;
      if (data[i + 1] > data[i] + 45 && data[i + 1] > data[i + 2] + 45) green++;
    }
    return [red, green];
  });
  expect(red).toBeGreaterThan(100);
  expect(green).toBeGreaterThan(100);
  await captureTable(page, info, 2491);
});

test("DOCX shows combined two-line text and upright vertical text #2490", async ({
  page,
}, info) => {
  const row = (value: string, attrs: string) =>
    `<w:p><w:r><w:rPr><w:sz w:val="60"/><w:eastAsianLayout ${attrs}/></w:rPr><w:t>${value}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    row("한글모양", 'w:combine="1" w:combineBrackets="round"') + row("세로쓰기", 'w:vert="1"'),
  );
  const paint = await readTextPaint(page);
  const top = paint.find(({ text }) => text === "한글");
  const bottom = paint.find(({ text }) => text === "모양");
  expect(top?.font).toContain("15px");
  expect((bottom?.y ?? 0) - (top?.y ?? 0)).toBeGreaterThan(9);
  expect(paint.some(({ text }) => text === "(")).toBe(true);
  const vertical = ["세", "로", "쓰", "기"].map((unit) => paint.find(({ text }) => text === unit));
  expect(vertical.every(Boolean)).toBe(true);
  expect((vertical[3]?.y ?? 0) - (vertical[0]?.y ?? 0)).toBeGreaterThan(75);
  await captureTable(page, info, 2490);
});

test("DOCX vertical compression reserves one line rather than the full upright stack #3370", async ({
  page,
}) => {
  const label = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const box = (compress: boolean) =>
    `<w:p><w:r><w:rPr><w:sz w:val="60"/><w:eastAsianLayout w:vert="1" w:vertCompress="${Number(compress)}"/></w:rPr><w:t>세워쓰기</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    label("Start tall") +
      box(false) +
      label("End tall") +
      label("Start compact") +
      box(true) +
      label("End compact"),
  );
  const paint = await readTextPaint(page);
  const y = (name: string) => {
    const point = paint.find(({ text }) => text === name);
    expect(point, name).toBeDefined();
    return point?.y ?? 0;
  };
  expect(y("End tall") - y("Start tall")).toBeGreaterThan(
    y("End compact") - y("Start compact") + 65,
  );
});
