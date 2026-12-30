export const BLOB_DOWNLOAD_REVOKE_DELAY_MS = 30_000;

/**
 * Triggers a browser file download from a `Blob` and defers `URL.revokeObjectURL`
 * for `revokeDelayMs` (default 30s) or early `pagehide` so Safari/Firefox never
 * abort slow downloads before reading the object URL (#4076).
 */
export function triggerBlobDownload(
  blob: Blob,
  fileName: string,
  revokeDelayMs = BLOB_DOWNLOAD_REVOKE_DELAY_MS,
): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined") return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  if (link.style) link.style.display = "none";
  document.body?.appendChild?.(link);
  link.click();
  document.body?.removeChild?.(link);
  let revoked = false;
  const win = typeof window !== "undefined" ? window : null;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    clearTimeout(timer);
    win?.removeEventListener?.("pagehide", revoke);
    URL.revokeObjectURL(url);
  };
  const timer = setTimeout(revoke, revokeDelayMs);
  win?.addEventListener?.("pagehide", revoke, { once: true });
  return true;
}
