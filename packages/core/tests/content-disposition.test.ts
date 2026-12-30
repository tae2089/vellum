import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFileName, resolveDocumentSource } from "../src/document-loader.js";

const url = "https://example.test/files/URL%20fallback.pdf?id=42#page=2";
const samples = [
  {
    label: "unquoted spaces followed by another parameter",
    header: "attachment; filename=My Report.pdf; foo=bar",
    name: "My Report.pdf",
  },
  {
    label: "quoted semicolon and escaped quotes",
    header: 'inline; filename="My; \\"Final\\" Report.pdf"; size=12',
    name: 'My; "Final" Report.pdf',
  },
  {
    label: "filename* after a plain fallback",
    header:
      "attachment; filename=My Report.pdf; filename*=UTF-8''%EB%B3%B4%EA%B3%A0%EC%84%9C%20A.pdf",
    name: "보고서 A.pdf",
  },
  {
    label: "filename* before a quoted fallback",
    header: "attachment; filename*=utf-8''A%3B%20B.pdf; filename=\"Fallback.pdf\"",
    name: "A; B.pdf",
  },
  {
    label: "a plain fallback before an invalid UTF-8 filename*",
    header: "attachment; filename=safe.pdf; filename*=UTF-8''%FF.pdf",
    name: "safe.pdf",
  },
  {
    label: "a plain fallback after an invalid UTF-8 filename*",
    header: "attachment; filename*=UTF-8'ko'%C3%28.pdf; filename=safe.pdf",
    name: "safe.pdf",
  },
  {
    label: "filename-like text inside unrelated quoted parameters",
    header:
      "attachment; note=\"draft; filename=other.pdf; filename*=UTF-8''fake.pdf\"; filename=Final Report.pdf",
    name: "Final Report.pdf",
  },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Content-Disposition filename parsing (#1446)", () => {
  it.each([
    ...samples,
    {
      label: "nonstandard quoting around a percent-encoded name",
      header: `attachment; filename*=UTF-8''"Report%20A.pdf"`,
      name: "Report A.pdf",
    },
    {
      label: "no leading disposition type",
      header: "filename=My Report.pdf; foo=bar",
      name: "My Report.pdf",
    },
    {
      label: "optional whitespace and repeated internal spaces",
      header: "attachment; FILENAME \t=  Q1  and Q2.pdf  ; foo=bar",
      name: "Q1  and Q2.pdf",
    },
    {
      label: "an equals sign inside an unquoted value",
      header: "attachment; filename=Project = Report.pdf",
      name: "Project = Report.pdf",
    },
    {
      label: "an escaped backslash in a quoted filename",
      header: 'inline; filename="A\\\\B.pdf"; note="ignored"',
      name: "A\\B.pdf",
    },
    {
      label: "escaped quotes around filename-like text in another parameter",
      header: 'inline; note="say \\"hello\\"; filename=wrong.pdf"; filename="Actual.pdf"',
      name: "Actual.pdf",
    },
    {
      label: "filename-like text stays part of the quoted filename",
      header: "inline; filename=\"Notes; filename*=UTF-8''part.pdf\"",
      name: "Notes; filename*=UTF-8''part.pdf",
    },
    {
      label: "percent-encoded quoted names",
      header: 'attachment; filename="Report%20A%3B%20B.pdf"',
      name: "Report A; B.pdf",
    },
    {
      label: "percent-encoded unquoted names",
      header: "attachment; filename=Report%20A.pdf",
      name: "Report A.pdf",
    },
    {
      label: "literal percent signs",
      header: "attachment; filename=100% Complete.pdf",
      name: "100% Complete.pdf",
    },
  ])("extracts $label", ({ header, name }) => {
    expect(extractFileName(url, header)).toBe(name);
  });

  it.each([
    null,
    "attachment",
    "attachment; x-filename=incorrect.pdf",
    "attachment; filename*=UTF-8''%FF.pdf",
    "attachment; filename*=UTF-8''report%2.pdf",
    'inline; note="filename=incorrect.pdf"',
  ])("uses the decoded URL path when the header has no filename (%s)", (header) => {
    expect(extractFileName(url, header)).toBe("URL fallback.pdf");
  });

  it("tries later headers after a malformed filename* and preserves malformed URL escapes", () => {
    const malformed = "attachment; filename*=UTF-8''%FF.pdf";
    expect(extractFileName(url, malformed, "attachment; filename=safe.pdf")).toBe("safe.pdf");
    expect(extractFileName("https://example.test/%FF.pdf", malformed)).toBe("%FF.pdf");
  });
});

describe("Content-Disposition on URL downloads (#1446)", () => {
  const bytes = new TextEncoder().encode("%PDF-1.7\nend");

  it.each(samples)("retains $label on a full GET", async ({ header, name }) => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      expect(new Headers(init?.headers).has("range")).toBe(false);
      return new Response(bytes, { headers: { "content-disposition": header } });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const source = await resolveDocumentSource(url, { enableRangeStreaming: false });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(source).toMatchObject({ fileName: name, mimeType: "application/pdf", bytes });
  });

  it.each(samples)("retains $label from HEAD across range GETs", async ({ header, name }) => {
    const requests: string[] = [];
    const etag = '"v1"';
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (init?.method === "HEAD") {
        requests.push("HEAD");
        return new Response(null, {
          headers: {
            "accept-ranges": "bytes",
            "content-length": String(bytes.length),
            "content-disposition": header,
            etag,
          },
        });
      }
      const range = new Headers(init?.headers).get("range") ?? "";
      const match = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!match) throw new Error("Expected a range request");
      requests.push(range);
      const start = Number(match[1]);
      const end = Number(match[2]);
      return new Response(bytes.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${bytes.length}`, etag },
      });
    };
    vi.stubGlobal("fetch", fetchImpl);
    const source = await resolveDocumentSource(new URL(url), {
      rangeChunkSize: 4,
      rangeConcurrency: 1,
    });
    expect(requests).toEqual(["HEAD", "bytes=0-3", "bytes=4-7", "bytes=8-11"]);
    expect(source).toMatchObject({ fileName: name, mimeType: "application/pdf", bytes });
  });
});
