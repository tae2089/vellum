import { describe, expect, it } from "vitest";
import type { ParsedIndirectObject } from "../src/pdf-object-parser.js";
import {
  applyWasmStreamDedup,
  deduplicatePdfStreams,
  verifiedStreamSplit,
} from "../src/pdf-optimizer-gc.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function object(objectNumber: number, body: string, generationNumber = 0): ParsedIndirectObject {
  return { objectNumber, generationNumber, bodyBytes: encodeRawLatin1(body) };
}

function stream(id: number, text = "q Q", dict = `/Length ${text.length}`, generation = 0) {
  return object(id, `<< ${dict} >>\nstream\n${text}\nendstream`, generation);
}

function proposal(duplicateObj: number, canonicalObj: number) {
  return { duplicateObj, canonicalObj };
}

function payload(obj: ParsedIndirectObject, others: ParsedIndirectObject[] = []) {
  const byId = new Map([obj, ...others].map((entry) => [entry.objectNumber, entry]));
  const split = verifiedStreamSplit(obj, byId);
  if (!split) return null;
  return decodeRawLatin1(obj.bodyBytes.subarray(split.dataStart, split.dataEnd));
}

const attachment = "first\nendstream\nlast\r\n";
const lengthObject = object(9, `% text length\n+${attachment.length} % bytes\n`, 2);
const details = "/Label (example /Length 5) /Params << /Length 5 >> % /Length 5\n";

describe("declared PDF stream lengths (#1482)", () => {
  it.each([
    `/Length ${attachment.length}`,
    `/L#65ngth +${attachment.length}`,
    "/Length 9 2 R",
    "/Length 9 % byte count\n2 R",
  ])("reads only the outer %s and keeps the entire attachment", (length) => {
    const file = stream(5, attachment, `${details}${length}`);
    expect(payload(file, [lengthObject])).toBe(attachment);
  });

  it("distinguishes an empty stream from a missing or ambiguous byte count", () => {
    expect(payload(stream(5, ""))).toBe("");
    expect(payload(stream(5, "abc", details))).toBeNull();
    expect(payload(stream(5, "abc", "/Length 3 /L#65ngth 3"))).toBeNull();
    expect(payload(stream(5, "abc", "/Length 2"))).toBeNull();
    expect(payload(stream(5, "abc", "/Length 3.0"))).toBeNull();
    expect(payload(object(5, "<< /Length 0 >>"))).toBeNull();
  });

  it("requires the referenced integer to exist in the declared generation", () => {
    const file = stream(5, attachment, "/Length 9 2 R");
    expect(payload(file)).toBeNull();
    expect(payload(file, [object(9, String(attachment.length), 1)])).toBeNull();
    expect(payload(file, [object(9, "(text)", 2)])).toBeNull();
    expect(payload(file, [object(9, "5", 2)])).toBeNull();
  });

  it("accepts at most one EOL separator after the last declared data byte", () => {
    const file = (gap: string) => object(5, `<< /Length 4 >>\nstream\nABC\n${gap}endstream`);
    for (const gap of ["", "\r", "\n", "\r\n"]) expect(payload(file(gap))).toBe("ABC\n");
    for (const gap of [" ", "\n\n", "\r\n\n"]) expect(payload(file(gap))).toBeNull();
  });
});

describe.each([
  { label: "TypeScript", run: deduplicatePdfStreams },
  {
    label: "WASM suggestion",
    run: (input: ParsedIndirectObject[]) => applyWasmStreamDedup(input, [proposal(6, 5)]),
  },
])("$label stream equality (#1482)", ({ run }) => {
  it("combines matching streams and only changes references to the matching generation", () => {
    const dict = "/Length 9 2 R /Type /EmbeddedFile";
    const input = [
      object(1, "<< /Files [5 3 R 6 3 R 6 1 R] /Note (6 3 R) >>"),
      stream(5, attachment, dict, 3),
      stream(6, attachment, dict, 3),
      stream(7, "6 3 R", "/Length 5 /File 6 3 R"),
      lengthObject,
    ];
    const original = structuredClone(input);
    const result = run(input);
    expect(result.deduplicatedStreamCount).toBe(1);
    expect(result.remap).toEqual(new Map([[6, 5]]));
    expect(result.objects).toStrictEqual([
      object(1, "<< /Files [5 3 R 5 3 R 6 1 R] /Note (6 3 R) >>"),
      original[1],
      stream(7, "6 3 R", "/Length 5 /File 5 3 R"),
      lengthObject,
    ]);
    expect(input).toStrictEqual(original);
  });

  it("ignores only outer whitespace when comparing two dictionaries", () => {
    const first = stream(5);
    const next = object(6, "\n  << /Length 3 >> \r\nstream\r\nq Q\r\nendstream\n");
    expect(run([first, next]).objects).toStrictEqual([first]);
  });

  it.each([
    { reason: "literal spacing", left: "/Title (A  B)", right: "/Title (A B)" },
    { reason: "token spacing", left: "/Title  (A)", right: "/Title (A)" },
    { reason: "letter case", left: "/Title (ABC)", right: "/Title (abc)" },
    { reason: "field order", left: "/A 1 /B 2", right: "/B 2 /A 1" },
  ])("keeps dictionary differences in $reason", ({ left, right }) => {
    const input = [stream(5, "abc", `${left} /Length 3`), stream(6, "abc", `${right} /Length 3`)];
    expect(run(input).objects).toStrictEqual(input);
  });

  it("keeps different data after a literal endstream line and the final data byte", () => {
    const dict = `${details}/Length 9 2 R`;
    const first = stream(5, attachment, dict);
    for (const other of [attachment.replace("last", "next"), `${attachment.slice(0, -1)} `]) {
      const input = [first, stream(6, other, dict), lengthObject];
      expect(run(input).objects).toStrictEqual(input);
    }
    const binary = [stream(5, "\x00\x80\xff"), stream(6, "\x00\x81\xff")];
    expect(run(binary).objects).toStrictEqual(binary);
  });

  it("preserves generations, non-streams and unresolved or repeated object definitions", () => {
    for (const input of [
      [stream(5), stream(6, "q Q", "/Length 3", 1)],
      [object(5, "<< /Title (Title) >>"), object(6, "<< /Title (Title) >>")],
      [stream(5, "abc", "/Length 9 0 R"), stream(6, "abc", "/Length 9 0 R")],
      [stream(5, "abc", "/Length 2"), stream(6, "abc", "/Length 2")],
      [stream(5), stream(6), stream(6, "new")],
    ]) {
      expect(run(input)).toStrictEqual({
        objects: input,
        deduplicatedStreamCount: 0,
        remap: new Map(),
      });
    }
  });
});

describe("WASM duplicate recommendations (#1482)", () => {
  it("allows several independent copies of one verified original", () => {
    const input = [stream(5), stream(6), stream(7)];
    const result = applyWasmStreamDedup(input, [proposal(7, 5), proposal(6, 5)]);
    expect(result.objects).toStrictEqual([input[0]]);
    expect(result.deduplicatedStreamCount).toBe(2);
  });

  it.each([
    { reason: "missing original", suggestions: [proposal(6, 4)] },
    { reason: "missing copy", suggestions: [proposal(4, 5)] },
    { reason: "self", suggestions: [proposal(6, 6)] },
    { reason: "repeated pair", suggestions: [proposal(6, 5), proposal(6, 5)] },
    { reason: "conflicting targets", suggestions: [proposal(6, 5), proposal(6, 7)] },
    { reason: "chain", suggestions: [proposal(7, 6), proposal(6, 5)] },
    { reason: "cycle", suggestions: [proposal(5, 7), proposal(7, 6), proposal(6, 5)] },
  ])(
    "skips $reason regardless of report order and still accepts independent pairs",
    ({ suggestions }) => {
      const input = [stream(5), stream(6), stream(7), stream(8, "abc"), stream(9, "abc")];
      for (const group of [suggestions, [...suggestions].reverse()]) {
        const result = applyWasmStreamDedup(input, [...group, proposal(9, 8)]);
        expect(result.remap).toEqual(new Map([[9, 8]]));
        expect(result.objects).toStrictEqual(input.slice(0, 4));
        expect(result.deduplicatedStreamCount).toBe(1);
      }
    },
  );
});
