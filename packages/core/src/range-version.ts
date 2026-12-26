/** Use the same validator for every range, including the initial chunk. RFC 9110 §13.1.5. */
export interface RangeVersion {
  header: "ETag" | "Last-Modified";
  value: string;
}

function httpTime(value: string | null) {
  if (!value) return Number.NaN;
  const time = Date.parse(value);
  return new Date(time).toUTCString() === value ? time : Number.NaN;
}

export function rangeVersion(headers: Headers): RangeVersion | null {
  const tag = headers.get("etag");
  if (tag !== null) {
    // Weak tags (including weak tags accompanied by a date) cannot be used for If-Range.
    return /^"[!#-~\x80-\xff]*"$/.test(tag) ? { header: "ETag", value: tag } : null;
  }
  const modified = headers.get("last-modified");
  // Leave a conservative margin for clocks on different intermediaries (§8.8.2.2).
  const age = httpTime(headers.get("date")) - httpTime(modified);
  return modified && age >= 60_000 ? { header: "Last-Modified", value: modified } : null;
}

/** The SDK owns these two headers. In particular, the fallback GET must be unconditional. */
export function downloadHeaders(base?: Record<string, string>) {
  if (!base) return;
  return Object.fromEntries(Object.entries(base).filter(([key]) => !/^(?:if-)?range$/i.test(key)));
}

export function rangeHeaders(version: RangeVersion, start: number, end: number) {
  return { range: `bytes=${start}-${end}`, "if-range": version.value };
}

export function matchesVersion(headers: Headers, version: RangeVersion) {
  return (
    (version.header === "ETag" || !headers.has("etag")) &&
    headers.get(version.header) === version.value
  );
}

export async function probeRange(fetchFn: typeof fetch, url: string, init: RequestInit) {
  try {
    const res = await fetchFn(url, { ...init, method: "HEAD" });
    if (!res.ok) return null;
    const acceptRanges = (res.headers.get("accept-ranges") ?? "").toLowerCase();
    const rawLength = Number(res.headers.get("content-length") ?? "0");
    const totalSize = Number.isFinite(rawLength) && rawLength > 0 ? Math.floor(rawLength) : 0;
    return {
      version: acceptRanges.includes("bytes") ? rangeVersion(res.headers) : null,
      totalSize,
      contentType: res.headers.get("content-type"),
      contentDisposition: res.headers.get("content-disposition"),
    };
  } catch {
    return null;
  }
}
