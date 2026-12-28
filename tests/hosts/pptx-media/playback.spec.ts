import { expect, type Page, test } from "@playwright/test";
import { openSlide } from "../pptx-table-fixture";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpUjQAAAABJRU5ErkJggg==";

function wav() {
  const data = Buffer.alloc(44 + 16000);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(16000, 40);
  return data;
}

/** Counts the object URLs made and released from now on. */
const watchUrls = (p: Page) =>
  p.addInitScript(() => {
    const urls = { made: 0, released: 0 };
    Object.assign(window, { mediaUrls: urls });
    const make = URL.createObjectURL.bind(URL);
    const release = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (value) => {
      if (value instanceof Blob && value.type === "audio/wav") urls.made++;
      return make(value);
    };
    URL.revokeObjectURL = (url) => {
      urls.released++;
      release(url);
    };
  });
const urls = (p: Page) =>
  p.evaluate(
    () => (window as unknown as { mediaUrls: { made: number; released: number } }).mediaUrls,
  );

test("PPTX internal sound plays only when asked and is released #3381", async ({ page: p }) => {
  await watchUrls(p);
  const xml =
    '<p:pic><p:nvPicPr><p:cNvPr id="3" name="Chime"/><p:nvPr><a:audioFile r:link="sound"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="poster"/></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="3048000" cy="1524000"/></a:xfrm></p:spPr></p:pic>';
  await openSlide(p, xml, {
    "ppt/media/poster.png": Buffer.from(PNG, "base64"),
    "ppt/media/a.wav": wav(),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="poster" Target="../media/poster.png"/><Relationship Id="sound" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/audio" Target="../media/a.wav"/></Relationships>',
    ),
  });
  const play = p.getByRole("button", { name: "Play sound: Chime" });
  await expect(play).toBeVisible();
  expect((await urls(p)).made).toBe(0);
  await play.focus();
  await p.keyboard.press("Enter");
  const player = p.locator("audio");
  await expect(player).toHaveAttribute("src", /^blob:/);
  await expect(player).toBeFocused();
  await p.keyboard.press("Escape");
  await expect(player).toHaveCount(0);
  await expect(play).toBeFocused();
  expect(await urls(p)).toMatchObject({ made: 1 });
  expect((await urls(p)).released).toBeGreaterThanOrEqual(1);
});

test("PPTX media buttons speak the viewer's language #3381", async ({ page: p }) => {
  const xml =
    '<p:pic><p:nvPicPr><p:cNvPr id="3" name="Chime"/><p:nvPr><a:audioFile r:link="sound"/></p:nvPr></p:nvPicPr><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="3048000" cy="1524000"/></a:xfrm></p:spPr></p:pic>';
  await openSlide(p, xml, {
    "ppt/media/a.wav": wav(),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="sound" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/audio" Target="../media/a.wav"/></Relationships>',
    ),
  });
  await expect(p.getByRole("button", { name: "Play sound: Chime" })).toBeVisible();
  await p.locator("vellum-viewer").evaluate((viewer: HTMLElement & { locale?: string }) => {
    viewer.locale = "ko";
  });
  await expect(p.getByRole("button", { name: "소리 재생: Chime" })).toBeVisible();
});
