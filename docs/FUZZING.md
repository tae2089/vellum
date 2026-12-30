# Fuzzing & Property-Based Testing (#1017)

Vellum validates untrusted binary and text formats with custom zero-dependency decoders (`zlibInflateSync`, `decodeTiffLzw`, `decodeCcittGroup3/4`, `parseCfbf`, `decodeXmlEntities`, and Rust parsers such as `xfdf_parse.rs` and `mini_regex.rs`).

## Running Quick Property Tests (part of `pnpm verify`)

Deterministic seeded mutation tests live in:

- `packages/core/tests/pr18-decoder-fuzz.test.ts`

Run directly with:

```bash
pnpm --filter @vellum-sdk/core test -- pr18-decoder-fuzz.test.ts
```

Every test uses a fixed PRNG seed so regressions reproduce identically across local runs and CI. Mutated inputs must terminate within time/output caps and return either valid output, `null`, or a handled error — never hang or leak unbounded memory.

## Running Rust `cargo fuzz` (nightly, extended runs)

On a machine with `cargo-fuzz` installed:

```bash
rustup toolchain install nightly
cargo install cargo-fuzz
```

Create or invoke fuzz targets for `vellum_core::import_xfdf`, `vellum_core::MiniRegex::try_compile`, and `vellum_core::verify_pdf_signatures` using synthetic corpus seeds only (never commit real user documents or PII).
