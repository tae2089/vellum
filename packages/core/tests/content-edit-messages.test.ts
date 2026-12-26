import { describe, expect, it } from "vitest";
import { getMessages } from "../src/i18n.js";

describe("content edit preview messages (#1614)", () => {
  it("distinguishes estimated wrapping from a single-line replacement in Korean", () => {
    const { reflowPreviewLines, contentEditSingleLineNotice: notice } = getMessages("ko").ui;
    expect(reflowPreviewLines).toBe("예상 줄 수");
    expect(notice).toMatch(/객체 하나.*미리보기.*줄바꿈.*적용되지 않/);
    expect(notice).toMatch(/한 줄로 저장.*쪽 밖.*잘릴 수/);
    expect(notice).toMatch(/여러 줄 배치.*호스트 앱/);
  });

  it("explains clipping and the host's role in multiline layout in English", () => {
    const { reflowPreviewLines, contentEditSingleLineNotice: notice } = getMessages("en").ui;
    expect(reflowPreviewLines).toBe("Estimated line count");
    expect(notice).toMatch(/one text object.*ignores.*line breaks.*preview/i);
    expect(notice).toMatch(/saved on one line.*may be clipped.*page edge/i);
    expect(notice).toMatch(/host app.*lay out multiple lines/i);
  });
});
