# PDF Crypto Design & WebCrypto Review Decisions

> Issue references: [#1202](https://github.com/tae2089/vellum/issues/1202), [#1327](https://github.com/tae2089/vellum/issues/1327), [#2121](https://github.com/tae2089/vellum/issues/2121)

## 1. Decision: Keep Synchronous Rust/WASM + TS Fallback for Current API; Defer WebCrypto to Future Async API

**Status:** Accepted (Phase 94-2)

### Context

Vellum encrypts PDFs using the PDF 1.7 / 2.0 Standard Security Handler (`RC4-128` V=2/R=3, `AES-128-CBC` V=4/R=4, and `AES-256-CBC` V=5/R=6 with ISO 32000-2 Algorithm 2.B). Large buffers offload to `vellum_core.wasm` inside the Dedicated Web Worker, falling back to pure TypeScript when WASM is unavailable or below the threshold.

During security review (#1202), we evaluated preferring the browser `WebCrypto` API (`globalThis.crypto.subtle`) for AES-CBC and SHA-256/384/512 operations.

### Evaluation

| Criterion                                        | WebCrypto (`crypto.subtle`)                                                                                                                             | Rust/WASM (`vellum_core`) + TS Fallback                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Execution model**                              | Strictly asynchronous (`Promise`-based)                                                                                                                 | Synchronous (matches current `encryptPdfBytes` / `aesCbcEncryptPkcs7` / `computeHash2B` API) |
| **RC4-128 (V=2/R=3)**                            | Not supported                                                                                                                                           | Supported                                                                                    |
| **MD5 (Algorithms 1/2/3/5)**                     | Not supported                                                                                                                                           | Supported                                                                                    |
| **AES-CBC no-pad (Algorithm 2.B)**               | Not supported (always PKCS#7 pads)                                                                                                                      | Supported (`aesCbcEncryptNoPad`)                                                             |
| **AES-ECB single block (Algorithm 10 `/Perms`)** | Not supported                                                                                                                                           | Supported (`aesEcbEncryptBlock`)                                                             |
| **AES-128/256-CBC + PKCS#7 stream encryption**   | Supported (hardware-accelerated, audited)                                                                                                               | Supported (~11× faster than JS in WASM; see `docs/BENCHMARKS.md`)                            |
| **SHA-256/384/512**                              | Supported                                                                                                                                               | Supported (Rust `sha2`; `computeHash2B` ~33× faster than JS in WASM)                         |
| **Non-extractable keys (`extractable: false`)**  | Only possible for bulk stream cipher step after raw key bytes exist; PDF key derivation (Algorithms 1/2/2.B/8/9/10) requires raw key bytes in user code | Keys stay inside JS/WASM memory; mitigated via explicit zeroization before free/return       |
| **Environment availability**                     | Secure contexts only (`https:` / `localhost`)                                                                                                           | All JS runtimes, Workers, and non-secure origins                                             |
| **CSPRNG**                                       | `crypto.getRandomValues` (sync, already used)                                                                                                           | Uses `crypto.getRandomValues`                                                                |

### Decision

1. **Retain synchronous Rust/WASM + pure-TS fallback** for the existing synchronous APIs (`encryptPdfBytes`, `aesCbcEncryptPkcs7`, `aesCbcEncryptNoPad`, `aesEcbEncryptBlock`, `computeHash2B`, `md5Bytes`, `rc4Transform`). Replacing them with `crypto.subtle` directly would be a breaking API change and still cannot eliminate raw-key derivation for PDF 1.7/2.0 Algorithms 1, 2, 2.B, 8, 9, and 10, RC4, MD5, or AES-ECB.
2. **Use `globalThis.crypto.getRandomValues`** for all CSPRNG keys, salts, IVs, and random owner passwords, and **isolate deterministic IV/entropy helpers** into the non-exported internal module `packages/core/src/pdf-aes-crypto-internal.ts` so callers of `@vellum-sdk/core` cannot accidentally pass fixed keys, salts, or IVs.
3. **Future async path:** If an async bulk-encryption API (e.g., `encryptPdfBytesAsync`) is introduced later, prefer `crypto.subtle.importKey(..., false, ["encrypt"])` + `crypto.subtle.encrypt({ name: "AES-CBC", iv }, ...)` and `crypto.subtle.digest` when `globalThis.crypto?.subtle` is available, keeping Rust/WASM for Algorithm 2.B / ECB / legacy RC4 / MD5 and non-secure-context fallback.

## 2. Defense-in-Depth Zeroization Strategy

Because a Dedicated Web Worker can process untrusted documents after encrypting or decrypting a PDF, sensitive material is wiped across all three memory layers:

1. **Rust (`crates/vellum-core/src/pdf_crypto.rs`, `crates/vellum-wasm/src/binary_ffi.rs`)**
   - `zeroize_bytes` / `zeroize_volatile` uses `std::ptr::write_volatile` followed by `std::sync::atomic::compiler_fence(Ordering::SeqCst)` so optimizers cannot elide writes.
   - `ZeroizingBytes` and `ZeroizingRoundKeys` `Drop` guards wipe expanded AES round keys, padded plaintext buffers, and partial decrypted plaintext on both normal return and early error/panic paths.
   - `encrypt_rc4` wipes the 256-byte RC4 S-box before exit; `expand_key` wipes intermediate key-schedule words.
   - `vellum_rs_free_bytes` volatile-zeroizes Rust-allocated output buffers before freeing; `vellum_rs_encrypt_aes_cbc` volatile-zeroizes its stack-copied IV.
2. **WASM Linear Memory (`packages/core/src/worker/binary-wasm-bridge.ts`, `packages/core/src/adapters/binary-wasm-helpers.ts`)**
   - `zeroizeAndFree` overwrites copied key, IV, plaintext, and output-length buffers with `0` inside `finally` before calling `_free`, even if an intermediate allocation throws.
   - Output regions returned by Rust WASM are overwritten with `0` before `_vellum_rs_free_bytes`.
   - `rc4TransformWithWasmFallback` clones keys only on the WASM path and wipes the temporary copy in `finally`.
3. **JavaScript (`packages/core/src/pdf-crypto.ts`, `pdf-aes-block.ts`, `pdf-aes-crypto.ts`, `pdf-encryption.ts`)**
   - `zeroizeBytes` (`.fill(0)`) clears MD5 blocks/padded inputs, RC4 S-boxes, padded passwords, intermediate password hashes, AES round keys/state blocks, Algorithm 2.B working buffers, salts, random IVs, unescaped literal string bytes, per-object derived keys, and file keys inside `finally` blocks.

### Residual Limitations

- JavaScript engines do not provide `mlock` or guaranteed heap erasure; immutable JS `string` passwords and GC-relocated copies cannot be deterministically overwritten by userland code.
- Browser WebAssembly linear memory is not zeroed automatically by the host engine on growth/reuse; explicit zeroization before free reduces exposure to subsequent reads inside the same Worker lifetime.
- Volatile writes prevent compiler dead-store elimination, not microarchitectural or speculative side channels.

## 3. Indirect & Direct Stream `/Length` Integrity (#1327)

When encrypting PDF streams (`packages/core/src/pdf-encryption-length.ts`):

- The outer top-level `/Length` entry is parsed via grammar-aware dictionary traversal (`rewritePdfEntries` / `streamLengthField`), ignoring nested dictionaries and strings.
- Direct `/Length` values are replaced at `depth === 1` with the actual encrypted stream byte length for both AES and RC4.
- Indirect `/Length N G R` targets (handling whitespace and comment variants) are validated strictly (must exist, matching generation, single non-negative integer, not shared ambiguously across multiple streams, and plaintext stream bounds must match). Their object body is updated to the actual encrypted byte length.
- Before `encryptPdfBytes` returns, `verifyEncryptedStreamLengths` re-parses every encrypted stream and confirms recorded `/Length` (direct or indirect) equals the actual encrypted byte length; otherwise it fails closed with `VellumError("PAGE_OPERATION_FAILED", ...)`.
