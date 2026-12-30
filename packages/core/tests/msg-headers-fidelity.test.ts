import { describe, expect, it } from "vitest";
import { parseEmailBytes } from "../src/adapters/email-adapter.js";
import { parseMsgStream } from "../src/adapters/msg-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import { buildSyntheticMsg, encodeUtf16LeZ } from "./helpers/synthetic-msg.js";

const SUBMIT = 0x00390040;
const DELIVERY = 0x0e060040;
const RECIPIENT_TYPE = 0x0c150003;

function properties(headerSize: number, entries: Array<[tag: number, value: bigint]>): Uint8Array {
  const out = new Uint8Array(headerSize + entries.length * 16);
  const view = new DataView(out.buffer);
  entries.forEach(([tag, value], i) => {
    view.setUint32(headerSize + i * 16, tag, true);
    view.setBigUint64(headerSize + i * 16 + 8, value, true);
  });
  return out;
}

const filetime = (iso: string) => (BigInt(Date.parse(iso)) + 11_644_473_600_000n) * 10_000n;
const text = (tag: string, value: string) => ({
  name: `__substg1.0_${tag}001F`,
  data: encodeUtf16LeZ(value),
});

function recipient(index: number, type: number | null, props: Record<string, string>) {
  const folder = `__recip_version1.0_#${index.toString(16).toUpperCase().padStart(8, "0")}`;
  return [
    ...(type === null
      ? []
      : [
          {
            folder,
            name: "__properties_version1.0",
            data: properties(8, [[RECIPIENT_TYPE, BigInt(type)]]),
          },
        ]),
    ...Object.entries(props).map(([tag, value]) => ({ folder, ...text(tag, value) })),
  ];
}

describe("MSG date (#2527)", () => {
  const sent = filetime("2026-01-02T03:04:05Z");
  const delivered = filetime("2026-02-03T04:05:06Z");
  const dateOf = (entries: Array<[number, bigint]>) =>
    parseEmailBytes(
      buildSyntheticMsg([
        text("0037", "Demo"),
        { name: "__properties_version1.0", data: properties(32, entries) },
      ]),
      "mail.msg",
    ).date;

  it.each([
    ["delivery stored first", [DELIVERY, delivered, SUBMIT, sent]],
    ["submit stored first", [SUBMIT, sent, DELIVERY, delivered]],
  ] as const)("prefers the sent time with %s", (_name, [a, av, b, bv]) => {
    expect(
      dateOf([
        [a, av],
        [b, bv],
      ]),
    ).toBe("Fri, 02 Jan 2026 03:04:05 GMT");
  });

  it("falls back to the delivery time when the sent time is missing or zero", () => {
    expect(dateOf([[DELIVERY, delivered]])).toBe("Tue, 03 Feb 2026 04:05:06 GMT");
    expect(
      dateOf([
        [SUBMIT, 0n],
        [DELIVERY, delivered],
      ]),
    ).toBe("Tue, 03 Feb 2026 04:05:06 GMT");
  });
});

describe("MSG FILETIME around the Unix epoch (#4129)", () => {
  const epoch = filetime("1970-01-01T00:00:00Z");
  const later = filetime("1970-01-02T00:00:00Z");

  it.each([
    [filetime("1969-12-31T00:00:00Z"), "Wed, 31 Dec 1969 00:00:00 GMT"],
    [epoch - 1n, "Wed, 31 Dec 1969 23:59:59 GMT"],
    [epoch, "Thu, 01 Jan 1970 00:00:00 GMT"],
    [later, "Fri, 02 Jan 1970 00:00:00 GMT"],
    [0n, "Fri, 02 Jan 1970 00:00:00 GMT"],
  ])("renders FILETIME %s in buffered and streamed MSGs", async (submitTime, date) => {
    const bytes = buildSyntheticMsg([
      text("0037", "Demo"),
      {
        name: "__properties_version1.0",
        data: properties(32, [
          [DELIVERY, later],
          [SUBMIT, submitTime],
        ]),
      },
    ]);
    expect(parseEmailBytes(bytes, "mail.msg").date).toBe(date);
    expect((await parseMsgStream(createBytesRandomAccessSource(bytes), "mail.msg")).date).toBe(
      date,
    );
  });
});

describe("MSG recipients (#2529)", () => {
  const parse = (streams: Parameters<typeof buildSyntheticMsg>[0]) =>
    parseEmailBytes(buildSyntheticMsg([text("0037", "Demo"), ...streams]), "mail.msg");

  it("builds To, Cc and Bcc from the recipient table in index order", () => {
    const email = parse([
      ...recipient(10, 1, { "3001": "Last", "39FE": "last@example.com" }),
      ...recipient(0, 1, { "3001": "First", "39FE": "first@example.com" }),
      ...recipient(1, 2, { "3001": "copy@example.com", "3003": "copy@example.com" }),
      ...recipient(2, 3, { "3003": "blind@example.com" }),
    ]);
    expect(email.to).toBe("First <first@example.com>; Last <last@example.com>");
    expect(email.cc).toBe("copy@example.com");
    expect(email.bcc).toBe("blind@example.com");
  });

  it("keeps display properties when present and fills only the missing ones", () => {
    const email = parse([
      text("0E04", "Shown"),
      ...recipient(0, 1, { "3001": "Ignored" }),
      ...recipient(1, 2, { "3001": "Copy" }),
    ]);
    expect(email.to).toBe("Shown");
    expect(email.cc).toBe("Copy");
  });

  it("does not show Exchange addresses or guess a missing recipient type", () => {
    const email = parse([
      ...recipient(0, 1, { "3001": "Kim", "3003": "/O=ORG/CN=KIM" }),
      ...recipient(1, null, { "3001": "Unknown" }),
    ]);
    expect(email.to).toBe("Kim");
    expect(email.cc).toBeUndefined();
  });
});
