/**
 * Shared limits and privacy-safe warnings for EML and MSG parsing (#1286, #1290, #1626).
 * Keep document contents (addresses, filenames, subjects, HTML text) out of warning strings (#819).
 */

/** Maximum HTML input characters processed before truncation (#1290). */
export const MAX_EMAIL_HTML_INPUT_CHARS = 256_000;

/** Maximum sanitized body text characters produced for EML and MSG (#1290). */
export const MAX_EMAIL_BODY_CHARS = 64_000;

/** Maximum number of paginated pages generated for EML and MSG (#1290). */
export const MAX_EMAIL_PAGES = 50;

/** Maximum characters kept for a single unfolded email header line (#1626). */
export const MAX_EMAIL_HEADER_LINE_CHARS = 1_024;

/** Maximum characters kept for a non-body Outlook MSG MAPI string property (#1657). */
export const MAX_MSG_PROPERTY_CHARS = 4_096;

/** Maximum characters processed per header block (top-level or MIME part) (#1626). */
export const MAX_EMAIL_HEADER_BLOCK_CHARS = 16_384;

/** Maximum cumulative bytes read from an Outlook MSG CFBF container (#1286). */
export const MAX_MSG_READ_BYTES = 16 * 1024 * 1024;

/** Maximum declared CFBF sectors permitted before rejecting header metadata (#1286). */
export const MAX_MSG_SECTORS = 262_144;

/** Maximum CFBF directory entries parsed from a MSG container (#1286). */
export const MAX_MSG_DIR_ENTRIES = 4_096;

/** Maximum FAT/DIFAT/MiniFAT chain steps allowed when reading MSG sectors (#1286). */
export const MAX_MSG_CHAIN_STEPS = 65_536;

export const EMAIL_WARNINGS = {
  htmlTruncated: "Some email HTML content was truncated because it exceeded the size limit.",
  pagesTruncated: "Some email pages were omitted because the page limit was exceeded.",
  headerTruncated: "Some email headers were truncated because they exceeded the length limit.",
  msgCorrupt:
    "The Outlook MSG file structure is invalid or corrupted and could not be read reliably.",
  msgReadLimit: "Some Outlook MSG data was skipped because the read limit was exceeded.",
  msgPropertyTruncated:
    "Some Outlook MSG property values were truncated because they exceeded the length limit.",
} as const;
