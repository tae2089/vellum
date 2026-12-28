import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

const box = (rot: string, vert: string, value: string) =>
  `<wps:wsp><wps:spPr><a:xfrm${rot}><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr${vert}/></wps:wsp>`;

for (const [name, rot, vert] of [
  ["rotated", ' rot="5400000"', ""],
  ["vertical", "", ' vert="eaVert"'],
]) {
  test(`#3414 DOCX ${name} text box keeps its text searchable`, async ({ page: p }) => {
    await openFloats(
      p,
      `<w:p>${anchor(box(rot, vert, "세로글자"), {})}<w:r><w:t>body</w:t></w:r></w:p>`,
    );
    const letters = async () => (await spans(p)).filter((s) => "세로글자".includes(s.text));
    await expect.poll(async () => (await letters()).length).toBe(4);
    // The letters follow each other down the page.
    const tops = (await letters()).map((s) => s.y);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    expect(new Set(tops.map(Math.round)).size).toBe(4);
  });
}

test("#3414 DOCX rotated vertical text box keeps its search boxes on the page", async ({
  page: p,
}) => {
  const turned = box(' rot="5400000"', ' vert="eaVert"', "세로글자");
  await openFloats(p, `<w:p>${anchor(turned, {})}<w:r><w:t>body</w:t></w:r></w:p>`);
  const letters = async () => (await spans(p)).filter((s) => "세로글자".includes(s.text));
  await expect.poll(async () => (await letters()).length).toBe(4);
  // The anchor stands at the top left of the text column.
  for (const { x, y } of await letters()) {
    expect(x).toBeGreaterThan(40);
    expect(y).toBeGreaterThan(40);
  }
});
