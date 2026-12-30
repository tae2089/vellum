import { describe, expect, it } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import {
  getDocumentPermissionSummary,
  inspectPdfPermissionAccessLevel,
  isOpenedWithOwnerPassword,
  resolveEffectiveUiPermissions,
  resolvePermissionAccessLevel,
} from "../src/pdf-encryption-inspect.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { resolveScrubReEncryptOptions } from "../src/worker/pdf-worker-save.js";
import { readPermissionInfo, resolveReloadPermissionInfo } from "../src/worker/pdfium-document.js";

function buildMinimalPdf(): Uint8Array {
  const header = "%PDF-1.4\n";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    "<< /Length 2 >>\nstream\n()\nendstream",
  ];
  const parts = [header];
  const offsets = [0];
  let cursor = header.length;
  objs.forEach((body, idx) => {
    offsets[idx + 1] = cursor;
    const chunk = `${idx + 1} 0 obj\n${body}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);
  return encodeRawLatin1(parts.join(""));
}

const RESTRICTED = { print: false, copy: false, modify: false, annotate: true };

describe("PDF permission summary 3-state access level (#1331)", () => {
  it("distinguishes owner, user, and unknown across rc4-128, aes-128, and aes-256", () => {
    const base = buildMinimalPdf();
    for (const algorithm of ["rc4-128", "aes-128", "aes-256"] as const) {
      const enc = encryptPdfBytes(base, {
        userPassword: "user-pass",
        ownerPassword: "owner-pass",
        algorithm,
        permissions: RESTRICTED,
      }).bytes;

      const ownerSummary = getDocumentPermissionSummary(enc, "owner-pass");
      expect(ownerSummary, `${algorithm} owner`).toMatchObject({
        accessLevel: "owner",
        openedWithOwnerPassword: true,
        permissions: RESTRICTED,
        hasRestrictions: true,
      });
      expect(
        resolveEffectiveUiPermissions(
          {
            permissions: ownerSummary?.permissions,
            openedWithOwnerPassword: ownerSummary?.openedWithOwnerPassword,
            permissionAccessLevel: ownerSummary?.accessLevel,
          },
          true,
        ),
        `${algorithm} owner ui`,
      ).toEqual({ canPrint: true, canCopy: true, canModify: true, canAnnotate: true });

      const userSummary = getDocumentPermissionSummary(enc, "user-pass");
      expect(userSummary, `${algorithm} user`).toMatchObject({
        accessLevel: "user",
        openedWithOwnerPassword: false,
        permissions: RESTRICTED,
        hasRestrictions: true,
      });
      expect(
        resolveEffectiveUiPermissions(
          {
            permissions: userSummary?.permissions,
            openedWithOwnerPassword: userSummary?.openedWithOwnerPassword,
            permissionAccessLevel: userSummary?.accessLevel,
          },
          true,
        ),
        `${algorithm} user ui`,
      ).toEqual({ canPrint: false, canCopy: false, canModify: false, canAnnotate: true });

      // Wrong password or missing password cannot verify owner status -> "unknown" & keep restrictions.
      for (const candidate of ["wrong-pass", undefined, ""] as const) {
        const unknownSummary = getDocumentPermissionSummary(enc, candidate);
        expect(unknownSummary, `${algorithm} unknown (${String(candidate)})`).toMatchObject({
          accessLevel: "unknown",
          openedWithOwnerPassword: false,
          permissions: RESTRICTED,
          hasRestrictions: true,
        });
        expect(
          resolveEffectiveUiPermissions(
            {
              permissions: unknownSummary?.permissions,
              openedWithOwnerPassword: unknownSummary?.openedWithOwnerPassword,
              permissionAccessLevel: unknownSummary?.accessLevel,
            },
            true,
          ),
          `${algorithm} unknown ui (${String(candidate)})`,
        ).toEqual({ canPrint: false, canCopy: false, canModify: false, canAnnotate: true });
      }
    }
  });

  it("classifies missing/corrupted /O, /U, or unsupported revision as unknown and keeps restrictions", () => {
    const base = buildMinimalPdf();
    const enc = encryptPdfBytes(base, {
      userPassword: "user-pass",
      ownerPassword: "owner-pass",
      algorithm: "rc4-128",
      permissions: { print: false, copy: false, modify: true, annotate: false },
    }).bytes;

    const missingO = encodeRawLatin1(decodeRawLatin1(enc).replace(/\/O\s*<[0-9A-Fa-f\s]+>/, ""));
    const missingU = encodeRawLatin1(
      decodeRawLatin1(enc).replace(/\/U\s*<[0-9A-Fa-f\s]+>/, "/U << /Bad 1 >>"),
    );
    const legacyR2 = encodeRawLatin1(decodeRawLatin1(enc).replace(/\/R\s+3\b/, "/R 2"));

    for (const [label, bytes] of [
      ["missing /O", missingO],
      ["missing /U", missingU],
      ["unsupported /R 2", legacyR2],
    ] as const) {
      const summary = getDocumentPermissionSummary(bytes, "owner-pass");
      expect(summary?.accessLevel, label).toBe("unknown");
      expect(summary?.openedWithOwnerPassword, label).toBe(false);
      expect(
        resolveEffectiveUiPermissions(
          {
            permissions: summary?.permissions,
            openedWithOwnerPassword: summary?.openedWithOwnerPassword,
            permissionAccessLevel: summary?.accessLevel,
          },
          true,
        ),
        `${label} effective`,
      ).toEqual({ canPrint: false, canCopy: false, canModify: true, canAnnotate: false });
    }
    expect(inspectPdfPermissionAccessLevel(base, undefined)).toBe("unknown");
    expect(getDocumentPermissionSummary(base, "anything")).toBeNull();
  });

  it("treats permissions-only PDF opened without password as user access with restrictions", () => {
    const enc = encryptPdfBytes(buildMinimalPdf(), {
      userPassword: "",
      ownerPassword: "owner-only-password",
      algorithm: "rc4-128",
      permissions: { print: false, copy: false, modify: false, annotate: false },
    }).bytes;
    expect(getDocumentPermissionSummary(enc, undefined)).toMatchObject({
      accessLevel: "user",
      openedWithOwnerPassword: false,
      permissions: { print: false, copy: false, modify: false, annotate: false },
    });
    expect(getDocumentPermissionSummary(enc, "owner-only-password")).toMatchObject({
      accessLevel: "owner",
      openedWithOwnerPassword: true,
    });
  });

  it("keeps restrictions when permissionAccessLevel is unknown even if legacy flag is true", () => {
    const doc = {
      permissions: { print: false, copy: false, modify: false, annotate: false },
      openedWithOwnerPassword: true,
      permissionAccessLevel: "unknown" as const,
    };
    expect(resolvePermissionAccessLevel(doc)).toBe("unknown");
    expect(resolveEffectiveUiPermissions(doc, true)).toEqual({
      canPrint: false,
      canCopy: false,
      canModify: false,
      canAnnotate: false,
    });
    expect(resolveEffectiveUiPermissions(doc, false)).toEqual({
      canPrint: true,
      canCopy: true,
      canModify: true,
      canAnnotate: true,
    });
  });

  it("keeps save-time protection preservation fail-closed for unverified/broken metadata", () => {
    const base = buildMinimalPdf();
    for (const algorithm of ["rc4-128", "aes-256"] as const) {
      const enc = encryptPdfBytes(base, {
        userPassword: "user-pass",
        ownerPassword: "owner-pass",
        algorithm,
        permissions: RESTRICTED,
      }).bytes;
      const brokenU = encodeRawLatin1(
        decodeRawLatin1(enc).replace(/\/U\s*<[0-9A-Fa-f\s]+>/, "/U << /Corrupt 1 >>"),
      );
      // Save helper MUST still fail closed (true) so existing protection is never silently overwritten.
      expect(isOpenedWithOwnerPassword(brokenU, "user-pass"), `${algorithm} broken`).toBe(true);
      expect(
        () => resolveScrubReEncryptOptions(brokenU, "user-pass", undefined),
        `${algorithm} save guard`,
      ).toThrow(/Cannot preserve existing user\/owner passwords/);
      // Verified user password still re-encrypts preserving algorithm & exact /P flags.
      expect(resolveScrubReEncryptOptions(enc, "user-pass", undefined)).toEqual({
        userPassword: "user-pass",
        algorithm,
        permissions: RESTRICTED,
        rawPermissionFlags: expect.any(Number),
      });
    }
  });

  it("populates declarative encryption & canPreserveEncryption and preserves advisory UI restrictions on reload (#4040)", () => {
    const base = buildMinimalPdf();
    expect(readPermissionInfo(base, undefined)).toBeUndefined();

    const enc = encryptPdfBytes(base, {
      userPassword: "user-pass",
      ownerPassword: "owner-pass",
      algorithm: "aes-256",
      permissions: RESTRICTED,
    });
    const userInfo = readPermissionInfo(enc.bytes, "user-pass");
    expect(userInfo?.canPreserveEncryption).toBe(true);
    expect(userInfo?.encryption).toEqual({
      algorithm: "aes-256",
      permissionFlags: enc.permissionFlags,
      permissions: RESTRICTED,
      hasRestrictions: true,
    });

    const ownerInfo = readPermissionInfo(enc.bytes, "owner-pass");
    expect(ownerInfo?.canPreserveEncryption).toBe(false);
    expect(ownerInfo?.encryption?.algorithm).toBe("aes-256");

    const free = encryptPdfBytes(base, {
      userPassword: "",
      ownerPassword: "owner-only",
      algorithm: "aes-128",
      permissions: RESTRICTED,
    });
    const freeInfo = readPermissionInfo(free.bytes, undefined);
    expect(freeInfo?.canPreserveEncryption).toBe(false);
    expect(freeInfo?.encryption?.algorithm).toBe("aes-128");

    // In-memory redaction decryption reload keeps advisory permissions while clearing encryption metadata.
    const reloaded = resolveReloadPermissionInfo(base, undefined, userInfo, null);
    expect(reloaded).toEqual({
      permissions: RESTRICTED,
      openedWithOwnerPassword: false,
      permissionAccessLevel: "user",
    });
    expect(resolveReloadPermissionInfo(base, undefined, userInfo, undefined)).toBe(userInfo);
    expect(resolveReloadPermissionInfo(base, undefined, userInfo, "")).toBeUndefined();
    expect(resolveReloadPermissionInfo(base, undefined, undefined, undefined)).toBeUndefined();
  });
});
