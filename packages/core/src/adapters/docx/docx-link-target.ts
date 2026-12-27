export function isSafeExternalUrl(url: string): boolean {
  if (url.startsWith("#") && url.length > 1) return true;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}
