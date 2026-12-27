# PDF Signature Verification Policy & Bounds

This document defines the security rules, allowlists, certificate selection invariants, and linear-time resource limits enforced by `vellum-core` (`crates/vellum-core/src/signature_*.rs`).

## 1. Post-Signature Incremental Change Allowlist (#1275)

When a PDF contains bytes after a signature's `/ByteRange` (either before a subsequent signature or as a trailing update), Vellum parses every object across all `xref`, `trailer`, `startxref`, and `%%EOF` sections and classifies each object strictly on a fail-closed allowlist (`IncrementChangeCategory`):

| Category               | Permitted Objects                                                                                                                                                                                                                                                           | Visual Impact                                                                                                                                       | Policy Outcome                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `ltv_dss`              | New/updated `/DSS` or `/VRI` dicts (no stream), raw DER streams (ASN.1 `SEQUENCE` `0x30`, no `/Filter`) referenced by `/DSS`/`/VRI`, catalog `/DSS`-only updates (no `/OpenAction`, `/JS`, `/JavaScript`, `/AA`)                                                            | No (`affectsVisual: false`)                                                                                                                         | `allowed` (preserves `valid` / `unverified` status)                                               |
| `subsequent_signature` | New `/Type /Sig` or `/Type /DocTimeStamp` dicts, unsigned `/Subtype /Widget` `/FT /Sig` widgets without `/AP`, non-script `/AcroForm` `/Fields` linkage (no `/V`, `/DV`, `/RV`), catalog `/AcroForm`/`/Perms` updates                                                       | No (`affectsVisual: false`) unless `/Page` `/Annots` changes (`affectsVisual: true`, `visual_review_required` while keeping valid multi-sig status) | `allowed` (or `visual_review_required` when `/Page` `/Annots` changes)                            |
| `form_fill`            | Non-signature `/Subtype /Widget` with `/FT` in `{/Tx, /Btn, /Ch}` and no `/AP`, `/AA`, `/JS`, `/JavaScript`, `/OpenAction`                                                                                                                                                  | Yes (`affectsVisual: true`)                                                                                                                         | `visual_review_required` — status remains `modified_after_signing` (never silently marked normal) |
| `structural_xref`      | Classic `xref` tables and new `/Type /XRef` streams placed at a recorded `startxref` offset with valid `/Root` match and exact object offsets                                                                                                                               | No (`affectsVisual: false`)                                                                                                                         | `allowed` (requires accompanying `ltv_dss` or `subsequent_signature` anchor)                      |
| `unclassified`         | Everything else: content streams, `/Pages` edits, `/AP` appearance overrides on `/Sig` widgets, active actions/JS, duplicate non-sig object updates, unreferenced streams, filtered DSS streams, spoofed `/XRef`, trailer `/Root` mismatch, hidden post-`startxref` objects | Marked `true` for streams/widgets/`/AP`                                                                                                             | `rejected` — status remains `modified_after_signing`                                              |

Any unsupported `/XRef` compression/predictor filter, decompression failure, or limit overflow yields `outcome: "indeterminate"` and signature status `"unverifiable"`.

## 2. Unified Signer Certificate Selection (#1276)

Before cryptographic verification, certificate display, or trust-chain evaluation runs, `signature_signer::select_signer_cert` parses CMS `SignedData` **once** and resolves the signer certificate using full RFC 5652 §5.3 `SignerIdentifier` equality:

- **`IssuerAndSerialNumber`** (`SEQUENCE { issuer Name, serialNumber CertificateSerialNumber }`): requires exact equality on **both** raw DER `issuer` bytes **and** raw DER `serialNumber` bytes.
- **`SubjectKeyIdentifier`** (`[0] IMPLICIT OCTET STRING`): requires exact equality with the certificate's X.509 v3 `SubjectKeyIdentifier` extension (`2.5.29.14`) inner octet-string value.

The single selected certificate is passed identically to:

1. RSA/ECDSA signature and `messageDigest` verification.
2. `PdfSignatureInfo.certificate` display metadata.
3. Trust-chain construction (matching exact DER `issuer == subject`), validity checks, crypto chain verification, and root SHA-256 fingerprint pinning.

If `SignerInfos` contains multiple entries, `SignerIdentifier` is unrecognized, zero certificates match, or two or more certificates match (ambiguous), Vellum fails closed with `status: "unverifiable"`, `certificate: null`, `cryptographicallyVerified: false`, and `chainStatus` set to `"ambiguous_signer"`, `"signer_not_found"`, or `"indeterminate_signer"`.

## 3. Linear-Time Verification & Resource Caps

| Constant                         | Default Limit | Exceeded Behavior                                                                                                    | Purpose                                                                         |
| -------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `MAX_SIGNATURE_CANDIDATES`       | `256`         | Stops scan, sets `scanLimitExceeded: true`, `scanStatus: "indeterminate_limit_exceeded"`, `allValidStructure: false` | Bounds total `/ByteRange` candidates inspected, including rejected ones (#1721) |
| `MAX_BYTE_RANGE_ARRAY_LEN`       | `128` bytes   | Rejects candidate without scanning to EOF                                                                            | Prevents unclosed `[` DoS (#1721)                                               |
| `SIG_DICT_SCAN_WINDOW`           | `128 KiB`     | Caches dict as `Unclosed` after first scan                                                                           | Prevents quadratic re-scanning of large enclosing dicts (#1721)                 |
| `MAX_COMPARED_INCREMENT_OBJECTS` | `1,024`       | Returns `outcome: "indeterminate"`, `objectLimitExceeded: true`, status `"unverifiable"`                             | Bounds post-signature incremental object comparison (#1278)                     |
| `MAX_XREF_ENTRIES`               | `4,096`       | Returns `XrefVerifyStatus::Unverifiable`                                                                             | Bounds classic `xref` table and `/XRef` stream row validation (#1278)           |
| `MAX_SIGNATURES_PER_DOC`         | `32`          | Stops adding signature entries                                                                                       | Caps per-document signature evaluation                                          |
| `MAX_TOTAL_HASH_BYTES`           | `64 MiB`      | Marks excess entry `"not_checked_limit_exceeded"`                                                                    | Caps total hashed byte volume                                                   |

### Complexity Guarantees

- **Candidate scanning (`#1721`)**: `signature_scan::DictSpanCache` caches enclosing dictionary inspection results by `dict_start`, skips binary `stream ... endstream` / `(...)` / `%` comments in a single pass, and records `no_endstream_from` so failed searches never re-scan to EOF. Doubling candidate count performs ~2× work.
- **Post-signature comparison (`#1278`)**: `signature_prev_index::PrevObjectIndex` indexes prior PDF object body spans and trailer `/Root` incrementally so every byte of the prior revision is scanned **at most once** across all signature boundaries, serving object lookups in O(1). `find_obj_end` restricts `stream` searches to `[scan..end_pos]`, and large dictionary comparisons switch to `HashMap` lookup. Doubling object count performs ~2× work.
