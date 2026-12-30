import { describe, expect, it, vi } from "vitest";
import { parseEmailBytes } from "../src/adapters/email-parser.js";
import { parseMsgStream } from "../src/adapters/msg-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import { buildAnsiCodepageMsg, WINDOWS_MSG_CODEPAGE_FIXTURES } from "./helpers/synthetic-msg.js";

const INTERNET_CODEPAGE = 0x3fde0003;
const MESSAGE_CODEPAGE = 0x3ffd0003;
const UNKNOWN = 99999;
const filename = "codepage.msg";

async function checkMsgCodepage(
  codepages: readonly (readonly [tag: number, codepage: number])[],
  bytes: readonly number[],
  expected: string,
): Promise<void> {
  const msg = buildAnsiCodepageMsg(codepages, bytes);
  const source = createBytesRandomAccessSource(msg);
  const readAll = vi.spyOn(source, "readAll");
  const buffered = parseEmailBytes(msg, filename);
  const streamed = await parseMsgStream(source, filename);

  const properties = { format: "msg", subject: expected, bodyText: expected, from: "Юникод 한글" };
  expect(buffered).toMatchObject(properties);
  expect(streamed).toMatchObject(properties);
  expect(readAll).not.toHaveBeenCalled();
}

describe("Outlook MSG ANSI property decoding (#4128)", () => {
  it.each(WINDOWS_MSG_CODEPAGE_FIXTURES)(
    "decodes Windows-$codepage ANSI and independent Unicode properties in both readers",
    async ({ codepage, ansiText, expected }) => {
      await checkMsgCodepage([[INTERNET_CODEPAGE, codepage]], ansiText, expected);
    },
  );

  it.each([
    [
      [INTERNET_CODEPAGE, UNKNOWN],
      [MESSAGE_CODEPAGE, 1255],
    ],
    [
      [MESSAGE_CODEPAGE, 1255],
      [INTERNET_CODEPAGE, UNKNOWN],
    ],
  ] as const)(
    "falls back to a supported message codepage with Internet tag in either position (%j, %j)",
    async (first, second) => {
      await checkMsgCodepage([first, second], [0xe0], "א");
    },
  );

  it("uses a previously supported secondary codepage when the primary is unknown", async () => {
    await checkMsgCodepage(
      [
        [INTERNET_CODEPAGE, UNKNOWN],
        [MESSAGE_CODEPAGE, 1252],
      ],
      [0xe9],
      "é",
    );
  });

  it("keeps a supported Internet codepage ahead of the secondary codepage", async () => {
    await checkMsgCodepage(
      [
        [MESSAGE_CODEPAGE, 1255],
        [INTERNET_CODEPAGE, 1252],
      ],
      [0xe0],
      "à",
    );
  });

  it("retains the Korean 949 mapping", async () => {
    await checkMsgCodepage([[INTERNET_CODEPAGE, 949]], [0xc7, 0xd1, 0xb1, 0xdb], "한글");
  });

  it("uses UTF-8 when neither property has a supported codepage", async () => {
    await checkMsgCodepage(
      [
        [INTERNET_CODEPAGE, UNKNOWN],
        [MESSAGE_CODEPAGE, 0],
      ],
      [0xc3, 0xa9],
      "é",
    );
  });
});
