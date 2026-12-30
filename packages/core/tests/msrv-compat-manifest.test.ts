import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMsrvCompat } from "../../../scripts/check-msrv-compat.mjs";

function checkManifest(manifest: string, rustVersion = "1.80.0") {
  const root = mkdtempSync(join(tmpdir(), "vellum-msrv-manifest-"));
  const metadataPath = join(root, "metadata.json");
  try {
    writeFileSync(join(root, "Cargo.toml"), manifest);
    writeFileSync(metadataPath, JSON.stringify({ packages: [] }));
    return checkMsrvCompat({ root, metadataPath, rustVersion });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

describe("MSRV compatibility reads Cargo manifest requirements (#4136)", () => {
  it.each([
    '[workspace.package]\nedition = "2024"\nrust-version = "1.90"\n',
    "[workspace.package]\nedition = '2024'\nrust-version = '1.90'\n",
    String.raw`[workspace . "package"] # defaults
edition = '2024'
'rust-version' = "1.\u00390" # 1.90
`,
  ])("handles equivalent TOML string and key syntax (%j)", (manifest) => {
    const incompatible = checkManifest(manifest);
    expect(incompatible).toMatchObject({ ok: false, maxRequiredRust: "1.90" });
    expect(incompatible.errors.map((error: { code: string }) => error.code)).toEqual([
      "EDITION_INCOMPATIBLE",
      "WORKSPACE_MSRV_INCOMPATIBLE",
    ]);
    expect(checkManifest(manifest, "1.90.0")).toMatchObject({ ok: true, maxRequiredRust: "1.90" });
  });

  it("reads the manifest's root package requirement when workspace defaults are absent", () => {
    expect(checkManifest("[package]\nedition = '2018'\nrust-version = '2'\n")).toMatchObject({
      ok: false,
      maxRequiredRust: "2",
      errors: [{ code: "WORKSPACE_MSRV_INCOMPATIBLE" }],
    });
  });

  it.each(["1.90", "true", "'soon'", "'1.90-nightly'"])(
    "reports invalid explicit rust-version %s instead of treating it as absent",
    (value) => {
      expect(checkManifest(`[workspace.package]\nrust-version = ${value}\n`)).toMatchObject({
        ok: false,
        maxRequiredRust: null,
        errors: [{ code: "WORKSPACE_MSRV_INVALID" }],
      });
    },
  );

  it("reports malformed TOML separately from an absent requirement", () => {
    expect(checkManifest("[workspace.package]\nrust-version = '1.90\n")).toMatchObject({
      ok: false,
      errors: [{ code: "CARGO_TOML_INVALID" }],
    });
    expect(checkManifest('[workspace.package]\nname = "unversioned"\n')).toMatchObject({
      ok: true,
      maxRequiredRust: null,
    });
  });
});
