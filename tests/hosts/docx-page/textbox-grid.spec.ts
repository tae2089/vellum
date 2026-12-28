import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3427 DOCX text box lines follow the document grid", async ({ page: p }) => {
  const row = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${row("upper")}${row("lower")}</w:txbxContent></wps:txbx></wps:wsp>`;
  const grid = '<w:sectPr><w:docGrid w:type="lines" w:linePitch="800"/></w:sectPr>';
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 150, height: 120 })}<w:r><w:t>body</w:t></w:r></w:p>${grid}`,
  );
  const y = async (text: string) => (await spans(p)).find((s) => s.text === text)?.y ?? 0;
  await expect.poll(() => y("lower")).toBeGreaterThan(0);
  // One 40pt row apart, not the 16pt of the letters.
  expect((await y("lower")) - (await y("upper"))).toBeGreaterThan(30);
});
