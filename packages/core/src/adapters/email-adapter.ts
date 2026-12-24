import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  RenderOptions,
} from "../types.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const PAGE_W = 595;
const PAGE_H = 842;
const LINES_PER_PAGE = 42;

export interface ParsedEmailAttachment {
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedEmail {
  format: "eml" | "msg";
  subject: string;
  from: string;
  to: string;
  date: string;
  bodyText: string;
  attachments: ParsedEmailAttachment[];
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeQuotedPrintableBytes(raw: string): Uint8Array {
  const unfolded = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(unfolded.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeRfc2047Word(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]+)\?=/g,
    (_full, _charset, encoding, payload) => {
      try {
        if (String(encoding).toUpperCase() === "B") {
          return utf8Decoder.decode(decodeBase64Bytes(String(payload)));
        }
        const normalized = String(payload).replaceAll("_", " ");
        return utf8Decoder.decode(decodeQuotedPrintableBytes(normalized));
      } catch {
        return String(payload);
      }
    },
  );
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const val = decodeRfc2047Word(line.slice(sep + 1).trim());
    map.set(key, val);
  }
  return map;
}

function splitHeaderAndBody(raw: string): [string, string] {
  const crlfIdx = raw.indexOf("\r\n\r\n");
  if (crlfIdx >= 0) return [raw.slice(0, crlfIdx), raw.slice(crlfIdx + 4)];
  const lfIdx = raw.indexOf("\n\n");
  if (lfIdx >= 0) return [raw.slice(0, lfIdx), raw.slice(lfIdx + 2)];
  return [raw, ""];
}

function decodePartBody(body: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.toLowerCase();
  if (enc.includes("base64")) {
    try {
      return decodeBase64Bytes(body);
    } catch {
      return new TextEncoder().encode(body);
    }
  }
  if (enc.includes("quoted-printable")) {
    return decodeQuotedPrintableBytes(body);
  }
  return new TextEncoder().encode(body);
}

function extractFilename(headers: Map<string, string>): string | undefined {
  const disp = headers.get("content-disposition") ?? "";
  const ct = headers.get("content-type") ?? "";
  const match =
    /filename="([^"]+)"/i.exec(disp) ??
    /filename=([^\s;]+)/i.exec(disp) ??
    /name="([^"]+)"/i.exec(ct);
  return match?.[1] ? decodeRfc2047Word(match[1]) : undefined;
}

function parseMultipartBody(
  body: string,
  boundary: string,
  attachments: ParsedEmailAttachment[],
): string {
  const delimiter = `--${boundary}`;
  const chunks = body.split(delimiter).slice(1);
  const textParts: string[] = [];

  for (const chunk of chunks) {
    if (chunk.startsWith("--")) break;
    const trimmed = chunk.replace(/^\r?\n/, "");
    const [rawHeaders, rawBody] = splitHeaderAndBody(trimmed);
    const headers = parseHeaders(rawHeaders);
    const ct = headers.get("content-type") ?? "text/plain";
    const te = headers.get("content-transfer-encoding") ?? "";
    const disp = headers.get("content-disposition") ?? "";
    const decodedBytes = decodePartBody(rawBody.trimEnd(), te);

    if (disp.toLowerCase().includes("attachment")) {
      attachments.push({
        filename: extractFilename(headers) ?? "attachment.bin",
        contentType: ct.split(";")[0]?.trim() || "application/octet-stream",
        size: decodedBytes.byteLength,
      });
    } else if (ct.toLowerCase().startsWith("text/plain")) {
      textParts.push(utf8Decoder.decode(decodedBytes));
    } else if (ct.toLowerCase().startsWith("text/html") && textParts.length === 0) {
      const stripped = utf8Decoder
        .decode(decodedBytes)
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      textParts.push(stripped);
    }
  }
  return textParts.join("\n\n");
}

function isCfbfMsgMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/** Parses RFC 5322 `.eml` MIME emails or extracts basic CFBF metadata for `.msg` files. */
export function parseEmailBytes(bytes: Uint8Array, fileName = "message.eml"): ParsedEmail {
  if (isCfbfMsgMagic(bytes) || fileName.toLowerCase().endsWith(".msg")) {
    return {
      format: "msg",
      subject: fileName,
      from: "(Outlook MSG CFBF container)",
      to: "",
      date: "",
      bodyText: "Outlook .msg binary container detected. Convert to .eml for full MIME rendering.",
      attachments: [],
    };
  }

  const rawText = utf8Decoder.decode(bytes);
  const [headerBlock, bodyBlock] = splitHeaderAndBody(rawText);
  const headers = parseHeaders(headerBlock);
  const contentType = headers.get("content-type") ?? "text/plain";
  const boundaryMatch = /boundary="?([^";\s]+)"?/i.exec(contentType);
  const attachments: ParsedEmailAttachment[] = [];

  let bodyText = "";
  if (boundaryMatch?.[1]) {
    bodyText = parseMultipartBody(bodyBlock, boundaryMatch[1], attachments);
  } else {
    const te = headers.get("content-transfer-encoding") ?? "";
    bodyText = utf8Decoder.decode(decodePartBody(bodyBlock, te));
  }

  return {
    format: "eml",
    subject: headers.get("subject") || fileName,
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    date: headers.get("date") ?? "",
    bodyText: bodyText.trim(),
    attachments,
  };
}

function paginateEmailLines(email: ParsedEmail): string[][] {
  const headerLines = [
    `Subject: ${email.subject}`,
    ...(email.from ? [`From: ${email.from}`] : []),
    ...(email.to ? [`To: ${email.to}`] : []),
    ...(email.date ? [`Date: ${email.date}`] : []),
    ...(email.attachments.length > 0
      ? [`Attachments: ${email.attachments.map((a) => `${a.filename} (${a.size} B)`).join(", ")}`]
      : []),
    "---",
  ];
  const bodyLines = email.bodyText.split(/\r?\n/);
  const all = [...headerLines, ...bodyLines];
  const pages: string[][] = [];
  for (let i = 0; i < all.length; i += LINES_PER_PAGE) {
    pages.push(all.slice(i, i + LINES_PER_PAGE));
  }
  return pages.length > 0 ? pages : [[email.subject]];
}

export class EmailDocumentAdapter implements DocumentAdapter {
  readonly id = "email";
  private pageLines: string[][] = [];
  private info: DocumentInfo | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    if (
      lowerMime === "message/rfc822" ||
      lowerMime === "application/vnd.ms-outlook" ||
      lowerName.endsWith(".eml") ||
      lowerName.endsWith(".msg")
    ) {
      return true;
    }
    return isCfbfMsgMagic(bytes) && lowerName.endsWith(".msg");
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const email = parseEmailBytes(source.bytes, source.fileName);
    this.pageLines = paginateEmailLines(email);
    this.info = {
      title: email.subject || source.fileName || "Email",
      mimeType:
        source.mimeType ||
        (email.format === "msg" ? "application/vnd.ms-outlook" : "message/rfc822"),
      pageCount: this.pageLines.length,
      pages: this.pageLines.map((_, idx) => ({
        pageIndex: idx,
        width: PAGE_W,
        height: PAGE_H,
        rotation: 0,
      })),
      outline: [],
    };
    return this.info;
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const lines = this.pageLines[pageIndex] ?? [];
    const fullText = lines.join("\n");
    return {
      pageIndex,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      fullText,
      spans: lines.map((text, idx) => ({
        text,
        rect: { left: 0.08, top: (48 + idx * 17) / PAGE_H, width: 0.84, height: 15 / PAGE_H },
        fontSize: 12,
        charStart: 0,
        charEnd: text.length,
      })),
    };
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const lines = this.pageLines[pageIndex] ?? [];
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const cssW = Math.max(1, Math.round(PAGE_W * options.scale));
    const cssH = Math.max(1, Math.round(PAGE_H * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.fillStyle = "#0f172a";
    ctx.textBaseline = "top";
    lines.forEach((line, idx) => {
      ctx.font =
        idx === 0 && pageIndex === 0
          ? "700 13px system-ui, sans-serif"
          : "400 11px system-ui, sans-serif";
      ctx.fillText(line, 44, 48 + idx * 17, PAGE_W - 88);
    });
    ctx.restore();
  }

  dispose(): void {
    this.pageLines = [];
    this.info = null;
  }
}
