import { describe, expect, it } from "vitest";
import { IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import type { DocumentAdapter, LoadedDocumentSource } from "../src/types.js";

/**
 * Reusable document lifecycle contract test (#835):
 * verifies open(A) -> dispose() -> open(B) -> dispose() without leaking document A state.
 */
function describeAdapterLifecycleContract(
  label: string,
  createAdapter: () => DocumentAdapter,
  docA: LoadedDocumentSource,
  docB: LoadedDocumentSource,
  assertCleared: (adapter: DocumentAdapter) => void | Promise<void>,
  expectedTitles: { a?: string; b?: string } = {},
): void {
  describe(`Adapter lifecycle contract: ${label} (#835)`, () => {
    it("opens A, clears on dispose, opens B cleanly, and clears on final dispose", async () => {
      const adapter = createAdapter();
      const infoA = await adapter.load(docA, {});
      expect(infoA.title).toBe(expectedTitles.a ?? docA.fileName);
      expect(infoA.pageCount).toBeGreaterThanOrEqual(1);

      adapter.dispose();
      await assertCleared(adapter);

      const infoB = await adapter.load(docB, {});
      expect(infoB.title).toBe(expectedTitles.b ?? docB.fileName);
      expect(infoB.title).not.toBe(infoA.title);

      adapter.dispose();
      await assertCleared(adapter);
    });
  });
}

const enc = new TextEncoder();

describeAdapterLifecycleContract(
  "IfcBimDocumentAdapter",
  () => new IfcBimDocumentAdapter(),
  {
    bytes: enc.encode("DATA;#1=IFCWALL('w',$,'AlphaWall',$,$,$,$,$);ENDSEC;"),
    fileName: "alpha.ifc",
    mimeType: "model/ifc",
  },
  {
    bytes: enc.encode("DATA;#1=IFCSLAB('s',$,'BetaSlab',$,$,$,$,$);ENDSEC;"),
    fileName: "beta.ifc",
    mimeType: "model/ifc",
  },
  (ad) => {
    expect((ad as IfcBimDocumentAdapter).getDocument()).toBeNull();
  },
);

describeAdapterLifecycleContract(
  "Model3dDocumentAdapter",
  () => new Model3dDocumentAdapter(),
  {
    bytes: enc.encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3"),
    fileName: "tri-a.obj",
    mimeType: "model/obj",
  },
  {
    bytes: enc.encode("v 0 0 0\nv 2 0 0\nv 0 2 0\nf 1 2 3"),
    fileName: "tri-b.obj",
    mimeType: "model/obj",
  },
  (ad) => {
    const m = ad as Model3dDocumentAdapter;
    expect(m.getMesh()).toBeNull();
    expect(m.getClipPlane()).toBeNull();
  },
);

describeAdapterLifecycleContract(
  "EmailDocumentAdapter",
  () => new EmailDocumentAdapter(),
  {
    bytes: enc.encode("Subject: Alpha\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBody A"),
    fileName: "alpha.eml",
    mimeType: "message/rfc822",
  },
  {
    bytes: enc.encode("Subject: Beta\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBody B"),
    fileName: "beta.eml",
    mimeType: "message/rfc822",
  },
  async (ad) => {
    const res = await (ad as EmailDocumentAdapter).search("Body");
    expect(res.matches).toHaveLength(0);
  },
  { a: "Alpha", b: "Beta" },
);
