import { VellumError } from "./errors.js";

/** Allowlisted external URL schemes shared by link display and PDF link saving (#554, #903). */
export const ALLOWED_LINK_SCHEMES = ["http:", "https:", "mailto:", "tel:"] as const;

const SAFE_EXTERNAL_URI_RE = /^(?:https?:\/\/|mailto:|tel:)/i;

/** Returns true only when `uri` uses an allowlisted external scheme (`http:`, `https:`, `mailto:`, `tel:`). */
export function isSafeExternalUrl(uri: string): boolean {
  const trimmed = uri.trim();
  if (!trimmed || !SAFE_EXTERNAL_URI_RE.test(trimmed)) return false;
  // Reject ASCII control characters / CR / LF inside URIs.
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Strips query strings, fragments, and embedded credentials from a URL before
 * placing it in error messages, events, or logs (#949).
 */
export function redactUrlForError(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const withoutHash = trimmed.split("#")[0] ?? "";
    const withoutQuery = withoutHash.split("?")[0] ?? "";
    return withoutQuery.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
  }
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

/**
 * Validates that runtime WASM/assets URL stays same-origin by default or matches
 * an explicit HTTPS allowlist (localhost exempt for local dev) (#971).
 */
export function assertAllowedAssetsOrigin(
  assetsUrl: string,
  pageOrigin: string,
  allowedAssetOrigins?: readonly string[],
): void {
  let target: URL;
  try {
    target = new URL(assetsUrl, pageOrigin);
  } catch (err) {
    throw new VellumError("WASM_LOAD_FAILED", "Invalid assets URL.", { cause: err });
  }
  const pageUrl = new URL(pageOrigin);
  if (target.origin === pageUrl.origin) return;
  const allowSet = new Set((allowedAssetOrigins ?? []).map((o) => o.trim().replace(/\/+$/, "")));
  if (!allowSet.has(target.origin)) {
    throw new VellumError(
      "WASM_LOAD_FAILED",
      `Cross-origin assets origin blocked: ${target.origin}. Add it to allowedAssetOrigins to allow.`,
      { details: { origin: target.origin } },
    );
  }
  if (target.protocol !== "https:" && !isLocalHostname(target.hostname)) {
    throw new VellumError(
      "WASM_LOAD_FAILED",
      `Insecure cross-origin assets protocol rejected: ${target.protocol}`,
      { details: { origin: target.origin } },
    );
  }
}

/** Resolves `${assetsPath}/wasm` and validates its origin policy (#971). */
export function resolveSafeWasmBaseUrl(
  assetsPath: string,
  allowedAssetOrigins?: readonly string[],
): string {
  const base = assetsPath.replace(/\/+$/, "");
  const href = typeof location !== "undefined" ? location.href : "http://localhost/";
  const pageOrigin = typeof location !== "undefined" ? location.origin : "http://localhost";
  const resolved = new URL(`${base}/wasm`, href).href;
  assertAllowedAssetsOrigin(resolved, pageOrigin, allowedAssetOrigins);
  return resolved;
}

/**
 * Checks whether an external link URI belongs to an optional host-supplied domain allowlist (#973).
 * Non-HTTP schemes (`mailto:`, `tel:`) pass through when allowed by `isSafeExternalUrl`.
 */
export function isAllowedExternalDomain(uri: string, allowedDomains?: readonly string[]): boolean {
  if (!isSafeExternalUrl(uri)) return false;
  if (!allowedDomains || allowedDomains.length === 0) return true;
  if (!/^https?:\/\//i.test(uri.trim())) return true;
  try {
    const host = new URL(uri.trim()).hostname.toLowerCase();
    return allowedDomains.some((raw) => {
      const domain = raw.trim().toLowerCase().replace(/^\.+/, "");
      return domain.length > 0 && (host === domain || host.endsWith(`.${domain}`));
    });
  } catch {
    return false;
  }
}
