function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Read one value, including spaces in unquoted names and semicolons inside quotes. */
function readParameter(header: string, start: number) {
  let i = start;
  while (header[i] === " " || header[i] === "\t") i++;
  if (header[i] !== '"') {
    const next = header.indexOf(";", i);
    const end = next < 0 ? header.length : next;
    return { value: header.slice(i, end).trim(), end };
  }
  let value = "";
  for (i++; i < header.length; i++) {
    if (header[i] === '"') return { value, end: i + 1 };
    if (header[i] === "\\") i++;
    value += header[i] ?? "";
  }
  return { value: "", end: header.length };
}

function dispositionFileName(header: string): string {
  let plain = "";
  let cursor = 0;
  while (cursor < header.length) {
    const start = cursor;
    while (cursor < header.length && header[cursor] !== ";" && header[cursor] !== "=") cursor++;
    if (header[cursor] !== "=") {
      cursor++;
      continue;
    }
    const key = header.slice(start, cursor).trim().toLowerCase();
    const { value, end } = readParameter(header, cursor + 1);
    const next = header.indexOf(";", end);
    cursor = next < 0 ? header.length : next + 1;
    if (key === "filename" && !plain) plain = value;
    if (key === "filename*") {
      const encoded = /^utf-8'[^']*'(.+)$/i.exec(value)?.[1];
      if (encoded) return safeDecodeSegment(encoded.replace(/^["']|["']$/g, ""));
    }
  }
  return safeDecodeSegment(plain);
}

export function extractFileName(urlStr: string, ...headers: (string | null | undefined)[]): string {
  for (const header of headers) {
    const name = header && dispositionFileName(header);
    if (name) return name;
  }
  const raw = urlStr.split("#")[0]?.split("?")[0]?.split("/").pop() || "document";
  return safeDecodeSegment(raw);
}
