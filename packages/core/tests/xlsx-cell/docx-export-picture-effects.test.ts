import { describe, expect, it } from "vitest";
import { pushImagePdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const box = { x: 100, y: 100, width: 100, height: 50, mediaPath: "m" };

function drawn(pictureStyle?: object) {
  const objects: string[] = [];
  const sink = {
    pageXObjects: ["/Im1 5 0 R"],
    addStreamObj: (dict: string, data: Uint8Array) => {
      objects.push(`${dict}\n${new TextDecoder().decode(data)}`);
      return 9;
    },
  };
  const cmds: string[] = [];
  pushImagePdf(cmds, { ...box, pictureStyle }, 800, new Map([["m", "Im1"]]), (s) => s, sink);
  return { pdf: cmds.join("\n"), objects, sink };
}

describe("#3752 opacity and grayscale of a picture in a PDF exported from DOCX", () => {
  it("draws the picture through a form that applies both", () => {
    const { pdf, objects, sink } = drawn({ opacity: 0.4, gray: true });
    expect(pdf).toContain("/Fx1 Do Q");
    expect(sink.pageXObjects).toContain("/Fx1 9 0 R");
    expect(objects[0]).toContain("/BM /Saturation");
    expect(objects[0]).toContain("/I 5 0 R");
    expect(objects[0]).toContain("/S gs 0.5 g 0 0 1 1 re f");
    // The opacity fades the grey picture, not the grey square alone.
    expect(objects[1]).toContain("/ca 0.400");
    expect(objects[1]).toContain("/I 9 0 R");
  });

  it("leaves a picture without effects as it is", () => {
    for (const style of [undefined, { opacity: 1 }, { rot: 90 }]) {
      const { pdf, objects } = drawn(style);
      expect(pdf).toContain("/Im1 Do Q");
      expect(objects).toHaveLength(0);
    }
  });
});
