import { describe, expect, it } from "vitest";
import { getMessages } from "../../src/i18n.js";

describe("PPTX media control words (#3381)", () => {
  it("are in both bundles", () => {
    for (const locale of ["en", "ko"] as const) {
      const ui = getMessages(locale).ui;
      for (const key of ["mediaPlayAudio", "mediaPlayVideo", "mediaClose", "mediaFailed"] as const)
        expect(ui[key]).toBeTruthy();
      expect(ui.mediaPlayAudio).toContain("{title}");
    }
    expect(getMessages("ko").ui.mediaClose).toBe("재생기 닫기");
  });
});
