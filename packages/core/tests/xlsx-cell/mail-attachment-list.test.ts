import { describe, expect, it } from "vitest";
import { EmailDocumentAdapter, type EmailDocumentInfo } from "../../src/adapters/email-adapter.js";

const EML = [
  "Subject: Review",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/plain",
  "",
  "See the file.",
  "--b",
  'Content-Type: text/plain; name="review.txt"',
  'Content-Disposition: attachment; filename="review.txt"',
  "",
  "preview",
  "--b--",
  "",
].join("\r\n");

async function open(options?: { showAttachmentCountOnly: boolean }) {
  const source = {
    bytes: new TextEncoder().encode(EML),
    fileName: "a.eml",
    mimeType: "message/rfc822",
  };
  const info = await new EmailDocumentAdapter(options).load(source, {});
  return (info as EmailDocumentInfo).mailAttachments;
}

describe("#2502 mail attachments for the panel", () => {
  it("lists name, type and size with the #3482 bytes to download", async () => {
    const found = await open();
    expect(found).toEqual({
      count: 1,
      files: [{ fileName: "review.txt", mimeType: "text/plain", size: 7, data: expect.anything() }],
    });
    expect(new TextDecoder().decode(found?.files[0]?.data)).toBe("preview");
  });
  it("gives only the count in count-only mode", async () => {
    expect(await open({ showAttachmentCountOnly: true })).toEqual({ count: 1, files: [] });
  });
});
