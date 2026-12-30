# Contributing to Vellum

Thank you for your interest in contributing to Vellum! We welcome bug reports, documentation improvements, feature proposals, and pull requests.

## Code of Conduct

This project and everyone participating in it are governed by our [Code of Conduct](./CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.

## How to Contribute

- **Bug reports & feature requests**: Open an issue using the templates in `.github/ISSUE_TEMPLATE/`.
- **Larger changes & specs**: For new features or architectural changes, start with an Intent / Spec issue before opening a pull request so scope and layer boundaries can be agreed on first.
- **Documentation**: Typos, clarified API docs, and usage examples are always welcome.
- **Pull requests**: Keep each PR focused on a single issue or logical change.

## Local Setup

```bash
# Install workspace dependencies (pnpm@10.22.0)
pnpm install

# Run demo apps locally
pnpm dev:react
pnpm dev:vue

# Optional: rebuild Dual-WASM artifacts via Docker (not committed to Git)
pnpm build:wasm:docker

# Optional: sync @rhwp/core HWP WASM assets into self-hosted wasm/ folders
pnpm sync:rhwp
```

## Architecture & Code Conventions

Please follow the repository's layer boundaries and conventions (see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) for full details):

- **Layer boundaries**:
  - `crates/*` (Rust core / WASM): Domain IR, XFDF/JSON serialization, Undo/Redo, search/indexing, and crypto/compliance logic. No DOM or UI dependencies.
  - `packages/core` (`@vellum-sdk/core`): Headless TypeScript SDK, `DocumentAdapter`, Dedicated Web Worker bridge, and viewport/state management. No UI framework dependencies.
  - `packages/ui` (`@vellum-sdk/ui`) and framework wrappers (`packages/react`, `packages/vue`, `packages/angular`, `packages/svelte`): Shadow DOM UI and thin wrappers only. Do not implement core rendering or parsing logic here.
- **Threading model**: Heavy PDFium/WASM work must run asynchronously inside a Dedicated Web Worker—never synchronously on the main thread.
- **Naming & file limits**:
  - TypeScript / JavaScript: `kebab-case` filenames, `camelCase` functions/variables, `PascalCase` types/classes/components.
  - Rust / C++: `snake_case` filenames and functions.
  - Keep source files at or under **400 lines** (enforced automatically by `pnpm verify:boundaries`).
- **Build artifacts**: Do not commit compiled `.wasm` files.

## Pull Request Process & Verification

1. Create a focused branch per issue (e.g., `feat/issue-12-wasm-worker`).
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`<type>(<scope>): <subject>`).
3. Run the full verification suite before opening a PR:

```bash
# Full mechanical verification: boundaries, custom lint, Biome, rustfmt/clippy,
# Rust tests, full build, TypeScript unit tests, typecheck, and API contract checks
pnpm verify

# Optional: run Playwright E2E tests when changing rendering, UI, or browser behavior
pnpm exec playwright test --project=chromium --project=webkit
```

4. Link the related issue in your PR description (e.g., `Closes #12`). For UI or rendering changes, include screenshots or short screen recordings in the PR description.

## Security Issues

Please **do not** open public issues for security vulnerabilities. Report vulnerabilities privately via GitHub Security Advisories at `https://github.com/tae2089/vellum/security/advisories/new`. See [docs/SECURITY.md](./docs/SECURITY.md) for details on Vellum's security model.

## License

By contributing to Vellum, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
