import { expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parsePptxArchive } from "../../src/adapters/pptx/pptx-parser.js";
import { readPptxEmbeddedMedia } from "../../src/adapters/pptx/pptx-shape/embedded-media.js";

const encode = (s: string) => new TextEncoder().encode(s);
function silentWav() {
  const size = 1600;
  const wav = new Uint8Array(44 + size);
  const view = new DataView(wav.buffer);
  wav.set(encode("RIFF"));
  view.setUint32(4, size + 36, true);
  wav.set(encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(encode("data"), 36);
  view.setUint32(40, size, true);
  return wav;
}

function presentation(mediaXml: string, relationships: string, media: Record<string, Uint8Array>) {
  const xml = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="slide"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="slide" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="3" name="Sound"/><p:nvPr>${mediaXml}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="poster"/></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="1524000" cy="1016000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships>${relationships}<Relationship Id="poster" Target="../media/poster.png"/></Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(xml).map(([name, value]) => ({ name, data: encode(value) })),
    ...Object.entries(media).map(([name, data]) => ({ name: `ppt/media/${name}`, data })),
  ]);
}

const relation = (id: string, kind: string, file: string, mode = "") =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="../media/${file}" ${mode}/>`;
const sound = '<a:audioFile r:link="sound"/>';

it("#3381 detects an internal audio clip and reads file bytes only on request", async () => {
  const zip = presentation(sound, relation("sound", "audio", "sample.wav"), {
    "sample.wav": silentWav(),
  });
  const parsed = await parsePptxArchive(zip, "clip.pptx");
  const slide = parsed.slides[0];
  const clip = slide?.embeddedMedia?.[0];
  expect(clip).toMatchObject({
    id: "3",
    kind: "audio",
    archivePath: "ppt/media/sample.wav",
    mimeType: "audio/wav",
    title: "Sound",
    rect: { x: 40, y: 40, width: 120, height: 80 },
  });
  if (!clip) throw new Error("No audio clip");
  expect(await readPptxEmbeddedMedia(zip, clip)).toEqual(silentWav());
  expect(parsed.media.has(clip.archivePath)).toBe(false);
});

it("#3381 falls back to the internal p14 relationship for video and rejects fake media", async () => {
  const xml =
    '<a:videoFile r:link="outside"/><p:extLst><p:ext><p14:media r:embed="local"/></p:ext></p:extLst>';
  const zip = presentation(
    xml,
    relation("outside", "video", "sample.mp4", 'TargetMode="External"') +
      relation("local", "media", "sample.mp4"),
    { "sample.mp4": encode("not a video") },
  );
  const clip = (await parsePptxArchive(zip, "clip.pptx")).slides[0]?.embeddedMedia?.[0];
  expect(clip).toMatchObject({ kind: "video", mimeType: "video/mp4" });
  if (!clip) throw new Error("No video clip");
  expect(await readPptxEmbeddedMedia(zip, clip)).toBeNull();
});

it("#3381 does not treat an external or missing media relationship as playable", async () => {
  for (const [rels, files] of [
    [
      relation("sound", "audio", "sample.wav", 'TargetMode="External"'),
      { "sample.wav": silentWav() },
    ],
    [relation("sound", "audio", "sample.wav"), {}],
  ] as const) {
    const parsed = await parsePptxArchive(presentation(sound, rels, files), "external.pptx");
    expect(parsed.slides[0]?.embeddedMedia).toBeUndefined();
    expect(parsed.slides[0]?.hasUnsupportedMedia).toBe(true);
  }
});
