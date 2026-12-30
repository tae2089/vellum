import { describe, expect, it } from "vitest";
import { DicomWebClient } from "../src/adapters/dicomweb-client.js";

const encoder = new TextEncoder();

function bytes(...pieces: (string | Uint8Array)[]): Uint8Array {
  const chunks = pieces.map((piece) => (typeof piece === "string" ? encoder.encode(piece) : piece));
  const result = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function retrieve(body: Uint8Array, contentType: string): Promise<Uint8Array> {
  const client = new DicomWebClient({
    baseUrl: "https://dicom.invalid/",
    maxResponseBytes: body.byteLength,
    fetchImpl: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let offset = 0; offset < body.byteLength; offset += 7) {
              controller.enqueue(body.subarray(offset, offset + 7));
            }
            controller.close();
          },
        }),
        { headers: { "content-type": contentType } },
      ),
  });
  return client.retrieveInstance("1.2", "1.2.1", "1.2.1.1");
}

describe("DICOMweb multipart framing (#4119)", () => {
  it("preserves a boundary-shaped substring inside the payload", async () => {
    const body = bytes(
      "--abc\r\nContent-Type: application/dicom\r\n\r\nfoo--abcXYZ\r\n--abc--\r\n",
    );
    await expect(retrieve(body, "multipart/related; boundary=abc")).resolves.toEqual(
      bytes("foo--abcXYZ"),
    );
  });

  it("preserves binary payload bytes, false delimiters, and its own final CRLF", async () => {
    const payload = bytes(
      new Uint8Array([255, 0, 128, 10]),
      "--abc\r\n--abcXYZ\r\n--abc--xyz\r\n--abc \tnot padding\r\n",
      new Uint8Array([0, 255, 13, 10]),
    );
    const body = bytes(
      "--abc \t\r\nContent-Type: application/dicom\r\n\r\n",
      payload,
      "\r\n--abc-- \t\r\nIgnored epilogue",
    );
    await expect(retrieve(body, 'multipart/related; boundary="abc"')).resolves.toEqual(payload);
  });

  it("uses the quoted boundary parameter and stops at the next part after the preamble", async () => {
    const body = bytes(
      "Preamble with --study part (1) inside a line\r\n",
      "--study part (1)XYZ\r\n",
      "--study part (1)\r\nContent-Type: application/dicom\r\n\r\nfirst",
      "\r\n--study part (1) \t\r\nContent-Type: application/dicom\r\n\r\nsecond",
      "\r\n--study part (1)--\r\n",
    );
    await expect(
      retrieve(body, 'multipart/related; label="boundary=decoy"; BOUNDARY="study part (1)"'),
    ).resolves.toEqual(bytes("first"));
  });

  it("accepts an empty header block and a closing delimiter at end of response", async () => {
    const body = bytes("--abc\r\n\r\ninstance\r\n--abc--");
    await expect(retrieve(body, "multipart/related; boundary=abc")).resolves.toEqual(
      bytes("instance"),
    );
  });
});
