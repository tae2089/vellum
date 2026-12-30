import { randomUUID } from "node:crypto";
import http from "node:http";

export function buildTextPdf(pageCount, pageSizes = []) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds = [];

  for (let i = 1; i <= pageCount; i++) {
    const [width, height] = pageSizes[i - 1] ?? [612, 792];
    const stream = `BT /F1 16 Tf 56 ${height - 72} Td (Vellum Perf Page ${i} token-${i}) Tj ET`;
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;

  const chunks = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let cursor = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const buf = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, "ascii");
    chunks.push(buf);
    cursor += buf.length;
  }
  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

export function buildHighResImagePdf(pageCount = 6, width = 1200, height = 1000) {
  const rawImage = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 3;
    const base = (y * 255) / height;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x * 3;
      rawImage[idx] = (base + x) & 255;
      rawImage[idx + 1] = (y ^ x) & 255;
      rawImage[idx + 2] = 200;
    }
  }
  const objects = [];
  const addObj = (bufs) => {
    objects.push(bufs);
    return objects.length;
  };
  const catalogId = addObj([Buffer.alloc(0)]);
  const pagesId = addObj([Buffer.alloc(0)]);
  const pageIds = [];

  for (let i = 0; i < pageCount; i++) {
    const imgHeader = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rawImage.length} >>\nstream\n`,
      "ascii",
    );
    const imgId = addObj([imgHeader, rawImage, Buffer.from("\nendstream", "ascii")]);
    const content = `q 500 0 0 416 56 320 cm /Im0 Do Q`;
    const contentId = addObj([
      Buffer.from(
        `<< /Length ${Buffer.byteLength(content, "ascii")} >>\nstream\n${content}\nendstream`,
        "ascii",
      ),
    ]);
    const pageId = addObj([
      Buffer.from(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
        "ascii",
      ),
    ]);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = [Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, "ascii")];
  objects[pagesId - 1] = [
    Buffer.from(
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`,
      "ascii",
    ),
  ];

  const chunks = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let cursor = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const head = Buffer.from(`${i + 1} 0 obj\n`, "ascii");
    const tail = Buffer.from("\nendobj\n", "ascii");
    chunks.push(head, ...objects[i], tail);
    cursor += head.length + tail.length + objects[i].reduce((sum, b) => sum + b.length, 0);
  }
  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

/** RFC 9110 §14.1.2. Ignore malformed ranges and valid multipart requests. */
function parseSingleByteRange(header, length) {
  const match = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i.exec(header ?? "");
  if (!match) return null;
  const [, first, last, suffix] = match;
  const size = BigInt(length);
  if (suffix !== undefined) {
    const count = BigInt(suffix);
    if (count === 0n) return { unsatisfiable: true };
    if (length === 0) return null;
    return { start: count >= size ? 0 : Number(size - count), end: length - 1 };
  }
  const start = BigInt(first);
  const end = last ? BigInt(last) : size - 1n;
  if (last && end < start) return null;
  if (start >= size) return { unsatisfiable: true };
  return { start: Number(start), end: end >= size ? length - 1 : Number(end) };
}

export function startRangeServer(pdfBuffer, { advertiseVersion = true } = {}) {
  const etag = `"${randomUUID()}"`;
  let traffic = [];
  function takeTraffic() {
    const snapshot = traffic;
    traffic = [];
    return snapshot;
  }
  const commonHeaders = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "Range, If-Range",
    "access-control-expose-headers": "Accept-Ranges, Content-Range, ETag",
    "cross-origin-resource-policy": "cross-origin",
    "accept-ranges": "bytes",
    "content-type": "application/pdf",
    "cache-control": "no-store",
    ...(advertiseVersion ? { etag } : {}),
  };
  function record(req, status, versionMatched) {
    traffic.push({
      method: req.method,
      range: req.headers.range ?? null,
      ifRange: req.headers["if-range"] ?? null,
      status,
      versionMatched,
    });
  }
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === "OPTIONS") {
        res.writeHead(204, commonHeaders);
        res.end();
        return;
      }
      if (req.method === "HEAD") {
        res.writeHead(200, { ...commonHeaders, "content-length": String(pdfBuffer.length) });
        res.end();
        return;
      }
      const range = req.headers.range;
      const ifRange = req.headers["if-range"];
      const versionMatched = advertiseVersion && ifRange === etag;
      const resolved =
        req.method === "GET" && (ifRange === undefined || versionMatched)
          ? parseSingleByteRange(range, pdfBuffer.length)
          : null;
      if (resolved?.unsatisfiable) {
        res.writeHead(416, {
          ...commonHeaders,
          "content-range": `bytes */${pdfBuffer.length}`,
          "content-length": "0",
        });
        record(req, 416, versionMatched);
        res.end();
        return;
      }
      if (resolved) {
        const { start, end } = resolved;
        res.writeHead(206, {
          ...commonHeaders,
          "content-range": `bytes ${start}-${end}/${pdfBuffer.length}`,
          "content-length": String(end - start + 1),
        });
        record(req, 206, versionMatched);
        res.end(pdfBuffer.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { ...commonHeaders, "content-length": String(pdfBuffer.length) });
      record(req, 200, versionMatched);
      res.end(pdfBuffer);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/highres.pdf`, takeTraffic });
    });
  });
}

export function reportRangeTiming(ttfpMs, traffic) {
  const requests = traffic.filter(({ method }) => method === "GET");
  const partialRequests = requests.filter(({ status }) => status === 206);
  const fullRequests = requests.filter(({ status }) => status === 200);
  const verified =
    partialRequests.length > 0 &&
    fullRequests.length === 0 &&
    partialRequests.every(({ versionMatched }) => versionMatched);
  return {
    rangeTtfpMs: verified ? ttfpMs : null,
    urlTtfpMs: ttfpMs,
    urlLoadMode: fullRequests.length > 0 ? "full-download" : verified ? "range" : "unverified",
    requests,
  };
}
