import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDocumentSource } from "../src/document-loader.js";
import { ProgressivePdfLoader } from "../src/progressive-pdf-loader.js";
import { RangeChunkReader } from "../src/range-chunk-reader.js";

const url = "https://example.invalid/versioned.pdf";
const chunkSize = 1024;
const size = chunkSize * 2 + 17;
const original = new Uint8Array(size).fill(65);
const replacement = new Uint8Array(size).fill(66);
const etag = '"revision-1"';
const changed = '"revision-2"';
const modified = "Wed, 21 Oct 2015 07:28:00 GMT";
const later = "Wed, 21 Oct 2015 08:28:00 GMT";
const date = "Wed, 21 Oct 2015 09:28:00 GMT";
const dated = { "last-modified": modified, date };
const strong = { etag, ...dated };
const weak = { etag: `W/${etag}` };
const expectedRanges = ["bytes=0-1023", "bytes=1024-2047", "bytes=2048-2064"];

interface Part {
  start: number;
  end: number;
}

interface Version {
  etag?: string;
  date?: string;
  "last-modified"?: string;
}

function partial({ start, end }: Part, version: Version, total = size) {
  return new Response(original.slice(start, end + 1), {
    status: 206,
    headers: { date, ...version, "content-range": `bytes ${start}-${end}/${total}` },
  });
}

function full(bytes = replacement) {
  return new Response(bytes.slice(), {
    status: 200,
    headers: { date, etag: changed, "content-length": String(bytes.length) },
  });
}

function server(
  version: Version,
  respond: (part: Part) => Response | Promise<Response> = (part) => partial(part, version),
) {
  const requests: { method: string; range: string | null; ifRange: string | null }[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const range = headers.get("range");
    requests.push({ method, range, ifRange: headers.get("if-range") });
    if (method === "HEAD") {
      return new Response(null, {
        headers: { "content-length": String(size), "accept-ranges": "bytes", ...version },
      });
    }
    if (!range) return full();
    const [start, end] = range.slice(6).split("-").map(Number);
    return respond({ start, end });
  };
  return { requests, fetchImpl };
}

type Consumer = "RangeChunkReader" | "ProgressivePdfLoader" | "resolveDocumentSource";

async function download(
  consumer: Consumer,
  fetchImpl: typeof fetch,
  headers?: Record<string, string>,
) {
  if (consumer === "RangeChunkReader") {
    const reader = new RangeChunkReader({ url, chunkSize, fetchImpl, headers });
    await reader.init();
    return reader.readSlice(0, size);
  }
  if (consumer === "ProgressivePdfLoader") {
    const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl, headers });
    return loader.materializeAll(1);
  }
  vi.stubGlobal("fetch", fetchImpl);
  const doc = await resolveDocumentSource(url, {
    headers,
    rangeChunkSize: chunkSize,
    rangeConcurrency: 1,
  });
  return doc.bytes;
}

const head = { method: "HEAD", range: null, ifRange: null };
const get = { method: "GET", range: null, ifRange: null };
const parts = (ifRange: string) =>
  expectedRanges.map((range) => ({ method: "GET", range, ifRange }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const modes: Consumer[] = ["RangeChunkReader", "ProgressivePdfLoader", "resolveDocumentSource"];
describe.each(modes)("%s range version consistency (#1201)", (consumer) => {
  it.each([
    { label: "strong ETag", version: { etag }, expected: etag },
    { label: "strong ETag over Last-Modified", version: strong, expected: etag },
    { label: "Last-Modified and length", version: dated, expected: modified },
    {
      label: "Last-Modified 60 seconds before Date",
      version: { ...dated, date: "Wed, 21 Oct 2015 07:29:00 GMT" },
      expected: modified,
    },
  ])("sends $label as If-Range on every 206 request", async ({ version, expected }) => {
    const { requests, fetchImpl } = server(version);
    await expect(download(consumer, fetchImpl)).resolves.toEqual(original);
    expect(requests).toEqual([head, ...parts(expected)]);
  });

  it.each([
    { label: "no validator", version: {} },
    { label: "only a weak ETag", version: weak },
    { label: "a weak ETag and Last-Modified", version: { ...weak, ...dated } },
    { label: "Last-Modified without Date", version: { "last-modified": modified } },
    {
      label: "Last-Modified 59 seconds before Date",
      version: { ...dated, date: "Wed, 21 Oct 2015 07:28:59 GMT" },
    },
  ])("uses one full GET when HEAD has $label", async ({ version }) => {
    const { requests, fetchImpl } = server(version);
    await expect(download(consumer, fetchImpl)).resolves.toEqual(replacement);
    expect(requests).toEqual([head, get]);
  });

  it.each([
    { label: "missing ETag", version: strong, reply: dated },
    {
      label: "changed ETag with unchanged date",
      version: strong,
      reply: { ...dated, etag: changed },
    },
    { label: "strong ETag replaced by weak", version: strong, reply: { ...dated, ...weak } },
    { label: "missing Last-Modified", version: dated, reply: {} },
    { label: "changed Last-Modified", version: dated, reply: { "last-modified": later } },
    { label: "new ETag on a date-only version", version: dated, reply: strong },
    { label: "changed total length", version: dated, reply: dated, total: size + 1 },
  ])("discards incompatible partial data on $label", async ({ version, reply, total }) => {
    const { requests, fetchImpl } = server(version, (part) =>
      part.start === 0 ? partial(part, version) : partial(part, reply, total),
    );
    const result = download(consumer, fetchImpl);
    const ranges = parts("etag" in version ? etag : modified).slice(0, 2);
    if (consumer === "resolveDocumentSource") {
      // The general downloader can restart from a clean GET (#666).
      await expect(result).resolves.toEqual(replacement);
      expect(requests).toEqual([head, ...ranges, get]);
    } else {
      await expect(result).rejects.toMatchObject({ name: "VellumError", code: "FETCH_FAILED" });
      expect(requests).toEqual([head, ...ranges]);
    }
  });

  it("discards all earlier chunks when If-Range returns a complete new version", async () => {
    const { requests, fetchImpl } = server(strong, (part) =>
      part.start === 0 ? partial(part, strong) : full(),
    );
    await expect(download(consumer, fetchImpl)).resolves.toEqual(replacement);
    const expected = [head, ...parts(etag).slice(0, 2)];
    if (consumer === "resolveDocumentSource") expected.push(get);
    expect(requests).toEqual(expected);
  });

  it("sends only the SDK's range and validator even with preconfigured request headers", async () => {
    const { requests, fetchImpl } = server(strong);
    const headers = { range: "bytes=0-100", "If-Range": changed };
    await expect(download(consumer, fetchImpl, headers)).resolves.toEqual(original);
    expect(requests).toEqual([head, ...parts(etag)]);
  });

  it("checks the very first range against the version from HEAD", async () => {
    const { requests, fetchImpl } = server(strong, (part) => partial(part, { etag: changed }));
    const result = download(consumer, fetchImpl);
    if (consumer === "resolveDocumentSource") {
      await expect(result).resolves.toEqual(replacement);
      expect(requests).toEqual([head, parts(etag)[0], get]);
    } else {
      await expect(result).rejects.toMatchObject({ code: "FETCH_FAILED" });
      expect(requests).toEqual([head, parts(etag)[0]]);
    }
  });
});

it("shares one HEAD and validator across concurrent initial reads (#1201)", async () => {
  const { fetchImpl, requests } = server(strong);
  const reader = new RangeChunkReader({ url, chunkSize, fetchImpl });
  const [first, second] = await Promise.all([
    reader.readSlice(0, chunkSize),
    reader.readSlice(chunkSize, chunkSize),
  ]);
  expect(first).toEqual(original.slice(0, chunkSize));
  expect(second).toEqual(original.slice(chunkSize, 2 * chunkSize));
  expect(requests).toEqual([head, ...parts(etag).slice(0, 2)]);
});

describe.each([size - 128, size + 128])("complete replacement of length %i (#1201)", (length) => {
  const bytes = new Uint8Array(length).fill(66);
  const fixture = () =>
    server(strong, (part) => (part.start === 0 ? partial(part, strong) : full(bytes)));

  it("resizes the unpinned reader and discards the cached first chunk", async () => {
    const { fetchImpl, requests } = fixture();
    const reader = new RangeChunkReader({ url, chunkSize, fetchImpl });
    await expect(reader.readSlice(0, size)).resolves.toEqual(bytes.slice(0, size));
    expect(reader.getStats()).toMatchObject({
      totalSize: length,
      cachedChunks: 0,
      fallbackLoaded: true,
    });
    await expect(reader.readSlice(0, length)).resolves.toEqual(bytes);
    expect(requests).toEqual([head, ...parts(etag).slice(0, 2)]);
  });

  it("materializes all bytes at the new length in an unpinned loader", async () => {
    const { fetchImpl, requests } = fixture();
    const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl });
    await expect(loader.materializeAll(1)).resolves.toEqual(bytes);
    expect(loader.getState()).toMatchObject({
      totalBytes: length,
      loadedBytes: length,
      availableRanges: [{ start: 0, end: length }],
      fallbackToFullGet: true,
    });
    expect(requests).toEqual([head, ...parts(etag).slice(0, 2)]);
  });
});

it("keeps the complete replacement when an earlier 206 finishes late (#1201)", async () => {
  let deliver!: (response: Response) => void;
  const late = new Promise<Response>((resolve) => {
    deliver = resolve;
  });
  const { fetchImpl, requests } = server(strong, (part) => {
    if (part.start === 0) return partial(part, strong);
    return part.start === chunkSize ? late : full();
  });
  const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl });
  await loader.init();
  const pending = loader.fetchRange(chunkSize, chunkSize);
  const tail = await loader.fetchRange(2 * chunkSize, 17);
  expect(tail).toEqual(replacement.slice(2 * chunkSize));
  deliver(partial({ start: chunkSize, end: 2 * chunkSize - 1 }, strong));
  await expect(pending).resolves.toEqual(replacement.slice(chunkSize, 2 * chunkSize));
  expect(loader.getStats()).toMatchObject({ cachedChunks: 0, fallbackLoaded: true });
  expect(loader.readCachedSlice(0, size)).toEqual(replacement);
  await expect(loader.materializeAll()).resolves.toEqual(replacement);
  expect(requests).toEqual([head, ...parts(etag)]);
});

describe("version pinned for an open PDFium document (#1201)", () => {
  it("rejects a replacement until the previous document is cleared", async () => {
    const { fetchImpl } = server(strong, (part) =>
      part.start === 0 ? partial(part, strong) : full(),
    );
    const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl });
    await loader.init();
    loader.pinVersion();
    await expect(loader.fetchRange(chunkSize, chunkSize)).rejects.toMatchObject({
      code: "FETCH_FAILED",
    });
    expect(loader.getFullFallbackBytes()).toBeNull();
    expect(loader.readCachedSlice(0, chunkSize)).toEqual(original.slice(0, chunkSize));
    expect(loader.isRangeAvailable(chunkSize, chunkSize)).toBe(false);
    loader.clear();
    await expect(loader.materializeAll(1)).resolves.toEqual(replacement);
  });

  it("allows a complete response for the current version", async () => {
    const { fetchImpl } = server(strong, (part) =>
      part.start === 0
        ? partial(part, strong)
        : new Response(original.slice(), { headers: { etag } }),
    );
    const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl });
    await loader.init();
    loader.pinVersion();
    await expect(loader.materializeAll(1)).resolves.toEqual(original);
    expect(loader.getFullFallbackBytes()).toEqual(original);
  });
});

it("rejects an incomplete replacement even if its received length matches the old edition", async () => {
  const { fetchImpl } = server(strong, (part) =>
    part.start === 0
      ? partial(part, strong)
      : new Response(replacement.slice(), {
          headers: { etag: changed, "content-length": String(size + 1) },
        }),
  );
  const loader = new ProgressivePdfLoader({ url, chunkSize, fetchImpl });
  await expect(loader.materializeAll(1)).rejects.toMatchObject({ code: "FETCH_FAILED" });
  expect(loader.getFullFallbackBytes()).toBeNull();
});

it("drops failed probe metadata before retrying with an unversioned full response", async () => {
  const { fetchImpl } = server(strong, (part) => partial(part, { etag: changed }));
  let retry = false;
  const reader = new RangeChunkReader({
    url,
    chunkSize,
    fetchImpl: (input, init) => {
      if (!retry) return fetchImpl(input, init);
      return Promise.resolve(
        init?.method === "HEAD" ? new Response(null) : new Response(replacement.slice(1)),
      );
    },
  });
  await expect(reader.init()).rejects.toMatchObject({ code: "FETCH_FAILED" });
  retry = true;
  await expect(reader.init()).resolves.toMatchObject({
    totalSize: size - 1,
    rangeSupported: false,
  });
});
