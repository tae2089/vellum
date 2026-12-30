import { expect, it, vi } from "vitest";
import { makeDxfCodepageFixture } from "../../../tests/fixtures/dxf-codepage-fixture.js";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import { decodeDxfBytes, parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { streamDxfDocument } from "../src/adapters/dxf-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const CHUNK_BYTES = 4 * 1024 * 1024;

it.each([
  {
    label: "Windows-1252",
    codepage: "ANSI_1252",
    text: [0x43, 0x61, 0x66, 0xe9],
    expected: "Café",
    version: "AC1015",
  },
  {
    label: "CP949 multibyte split across 4 MiB with CR-only lines",
    codepage: "ANSI_949",
    text: [0xc7, 0xd1, 0xb1, 0xdb],
    expected: "한글",
    version: "AC1015",
    textOffset: CHUNK_BYTES - 1,
    eol: "\r",
  },
  {
    label: "AC1021 UTF-8 over a contradictory codepage with a split character",
    codepage: "ANSI_1252",
    text: [...new TextEncoder().encode("한글")],
    expected: "한글",
    version: "AC1021",
    textOffset: CHUNK_BYTES - 1,
  },
])(
  "decodes $label with the same result in buffered and streamed DXF",
  async ({ expected, label: _label, ...options }) => {
    const bytes = makeDxfCodepageFixture(options);
    const loaded = decodeDxfBytes(bytes);
    const buffered = parseDxfDocument(loaded.text);
    const source = createBytesRandomAccessSource(bytes);
    const readAll = vi.spyOn(source, "readAll");
    const readSlice = vi.spyOn(source, "readSlice");
    const streamed = await streamDxfDocument(source);

    expect(buffered.entities).toMatchObject([{ kind: "text", text: expected }]);
    expect(streamed).toEqual(buffered);
    expect(readAll).not.toHaveBeenCalled();
    if (options.textOffset !== undefined) {
      expect(bytes[CHUNK_BYTES - 1]).toBe(options.text[0]);
      expect(readSlice).toHaveBeenCalledWith(CHUNK_BYTES, bytes.length - CHUNK_BYTES);
    }
    expect(readSlice.mock.calls.every(([, length]) => length <= CHUNK_BYTES)).toBe(true);
  },
);

it("uses the existing 128 KiB header scan when the supplied prefix stops before the codepage", async () => {
  const bytes = makeDxfCodepageFixture({
    codepage: "ANSI_1252",
    text: [0x43, 0x61, 0x66, 0xe9],
    headerPaddingChars: 80 * 1024,
    textOffset: CHUNK_BYTES + 50,
  });
  const source = createBytesRandomAccessSource(bytes);
  const readAll = vi.spyOn(source, "readAll");
  const readSlice = vi.spyOn(source, "readSlice");
  const doc = await streamDxfDocument(source);
  expect(doc.entities).toMatchObject([{ kind: "text", text: "Café" }]);
  expect(readAll).not.toHaveBeenCalled();
  expect(readSlice.mock.calls).toEqual([
    [0, CHUNK_BYTES],
    [CHUNK_BYTES, bytes.byteLength - CHUNK_BYTES],
  ]);
  expect(readSlice.mock.calls.every(([, length]) => length <= CHUNK_BYTES)).toBe(true);
});

it("propagates an unknown streamed DXF codepage to the adapter as a UTF-8 fallback warning", async () => {
  const bytes = makeDxfCodepageFixture({
    codepage: "UNREGISTERED",
    text: [...new TextEncoder().encode("Café")],
  });
  const source = createBytesRandomAccessSource(bytes);
  const adapter = new DxfCadDocumentAdapter();
  const doc = await adapter.load(
    {
      bytes: bytes.subarray(0, 32),
      fileName: "unknown.dxf",
      mimeType: "image/vnd.dxf",
      randomAccess: source,
    },
    {},
  );
  expect(adapter.getVisibleEntities()).toMatchObject([{ kind: "text", text: "Café" }]);
  expect(doc.warnings).toEqual(decodeDxfBytes(bytes).warnings);
  expect(doc.warnings).toEqual(['Unknown DXF $DWGCODEPAGE "UNREGISTERED"; fell back to UTF-8.']);
});

it("ignores encoding declarations in data outside the HEADER section", async () => {
  const bytes = new TextEncoder().encode(
    [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "MTEXT",
      "1",
      "$DWGCODEPAGE",
      "3",
      "ANSI_1252",
      "0",
      "TEXT",
      "1",
      "Café",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n"),
  );
  const decoded = decodeDxfBytes(bytes);
  expect(decoded.text).toContain("Café");
  const streamed = await streamDxfDocument(createBytesRandomAccessSource(bytes));
  expect(streamed.entities.at(-1)).toMatchObject({ kind: "text", text: "Café" });
});

it("preserves the unsupported platform decoder warning on the streamed path", async () => {
  const OriginalDecoder = TextDecoder;
  class RestrictedDecoder extends OriginalDecoder {
    constructor(label?: string, options?: TextDecoderOptions) {
      super(label, options);
      if (label === "windows-1252") throw new RangeError("Unsupported encoding");
    }
  }
  vi.stubGlobal("TextDecoder", RestrictedDecoder);
  try {
    const bytes = makeDxfCodepageFixture({
      codepage: "ANSI_1252",
      text: [...new TextEncoder().encode("Café")],
    });
    const doc = await streamDxfDocument(createBytesRandomAccessSource(bytes));
    expect(doc.entities).toMatchObject([{ kind: "text", text: "Café" }]);
    expect(doc.warnings).toEqual([
      'Unsupported DXF codepage decoder "windows-1252"; fell back to UTF-8.',
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
