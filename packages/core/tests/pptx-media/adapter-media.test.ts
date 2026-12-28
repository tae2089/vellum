import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { PptxDocumentAdapter } from "../../src/adapters/pptx/pptx-adapter.js";

const encode = (s: string) => new TextEncoder().encode(s);
const wav = () => {
  const data = new Uint8Array(46);
  data.set(encode("RIFF"));
  new DataView(data.buffer).setUint32(4, 38, true);
  data.set(encode("WAVE"), 8);
  return data;
};

function deck(withSound: boolean) {
  const sound = withSound ? '<a:audioFile r:link="sound"/>' : "";
  const xml = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="slide"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="slide" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="3" name="Sound"/><p:nvPr>${sound}</p:nvPr></p:nvPicPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels":
      '<Relationships><Relationship Id="sound" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/audio" Target="../media/a.wav"/></Relationships>',
  };
  return buildStoredZip([
    ...Object.entries(xml).map(([name, value]) => ({ name, data: encode(value) })),
    { name: "ppt/media/a.wav", data: wav() },
  ]);
}

async function open(bytes: Uint8Array) {
  const adapter = new PptxDocumentAdapter();
  const info = await adapter.load(
    { bytes, fileName: "a.pptx", mimeType: "" },
    {} as Parameters<PptxDocumentAdapter["load"]>[1],
  );
  return { adapter, page: info.pages[0] };
}

describe("PPTX page media (#3381)", () => {
  it("is offered on its page and read only when asked", async () => {
    const { adapter, page } = await open(deck(true));
    const [clip] = page?.media ?? [];
    expect(clip).toMatchObject({ kind: "audio", mimeType: "audio/wav", title: "Sound" });
    expect(clip?.rect).toEqual({ x: 0, y: 0, width: 50, height: 50 });
    expect(await clip?.load()).toEqual(wav());
    adapter.dispose();
    expect(await clip?.load()).toBeNull();
  });

  it("is absent from a page without any", async () => {
    expect((await open(deck(false))).page).not.toHaveProperty("media");
  });
});
