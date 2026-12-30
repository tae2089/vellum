const encoder = new TextEncoder();

interface CodepageFixtureOptions {
  version?: string;
  codepage: string;
  text: readonly number[];
  headerPaddingChars?: number;
  textOffset?: number;
  eol?: string;
}

export function makeDxfCodepageFixture({
  version = "AC1015",
  codepage,
  text,
  headerPaddingChars = 0,
  textOffset,
  eol = "\n",
}: CodepageFixtureOptions): Uint8Array<ArrayBuffer> {
  const header =
    [
      "0",
      "SECTION",
      "2",
      "HEADER",
      "999",
      " ".repeat(headerPaddingChars),
      "9",
      "$ACADVER",
      "1",
      version,
      "9",
      "$DWGCODEPAGE",
      "3",
      codepage,
      "0",
      "ENDSEC",
    ].join(eol) + eol;
  const entities =
    [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "TEXT",
      "8",
      "LABELS",
      "10",
      "0",
      "20",
      "0",
      "40",
      "12",
      "1",
    ].join(eol) + eol;
  const padLength =
    textOffset === undefined
      ? 0
      : textOffset - header.length - entities.length - "999".length - 2 * eol.length;
  if (padLength < 0) throw new Error("DXF label offset precedes its entity header.");
  const padding = textOffset === undefined ? "" : ["999", " ".repeat(padLength), ""].join(eol);
  const prefix = encoder.encode(header + padding + entities);
  const suffix = encoder.encode(["", "0", "ENDSEC", "0", "EOF", ""].join(eol));
  const output = new Uint8Array(prefix.length + text.length + suffix.length);
  output.set(prefix, 0);
  output.set(text, prefix.length);
  output.set(suffix, prefix.length + text.length);
  return output;
}
