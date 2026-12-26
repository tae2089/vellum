import path from "node:path";
import { expect, test } from "@playwright/test";
import { attachmentArrayItems } from "../../packages/core/src/pdf-attachment-paths.js";
import {
  attachmentFields,
  attachmentValue,
} from "../../packages/core/src/pdf-attachment-values.js";
import { readClassicSource } from "../../packages/core/src/pdf-classic-xref.js";
import { budget } from "./pdf-edit-values-fixture";

const distBase = `/@fs/${path.resolve("packages/core/dist").replaceAll(path.sep, "/")}/`;
const fixture = `/@fs/${path.resolve("tests/e2e/pdf-edit-values-fixture.ts").replaceAll(path.sep, "/")}`;
const steps = ["source", "links", "form", "attachments", "bates"] as const;
type Step = (typeof steps)[number];

function literal(value: string) {
  return `(${value.replaceAll("(", "\\(").replaceAll(")", "\\)")})`;
}

function checkPageText(texts: string[], step: Step) {
  for (const text of ["Quarterly budget", budget.note, budget.resource]) {
    expect(texts).toContain(text);
  }
  for (const stamp of [budget.header, budget.footer, budget.bates]) {
    // PDFium can add a word separator before the number on the same line.
    const matches = texts.filter(
      (text) => text === stamp || (stamp === budget.footer && text === `${stamp} `),
    );
    expect(matches, stamp).toHaveLength(step === "bates" ? 1 : 0);
  }
}

// Follow the active catalog and page, not the original bytes retained by incremental saves.
function checkActiveValues(bytes: Uint8Array, step: Step, files: string[]) {
  const { objects, fields } = readClassicSource(bytes);
  const map = new Map(objects.map((item) => [item.objectNumber, item]));
  const dict = (value?: string) => attachmentFields(attachmentValue(value, map));
  const array = (value?: string) => Array.from(attachmentArrayItems(attachmentValue(value, map)));
  const catalog = dict(fields.get("Root"));
  const pages = dict(catalog.get("Pages"));
  const page = dict(array(pages.get("Kids"))[0]);
  if (step === "bates") {
    const last = array(page.get("Contents")).at(-1);
    const overlay = map.get(Number.parseInt(last ?? "", 10));
    const body = new TextDecoder().decode(overlay?.bodyBytes);
    for (const stamp of [budget.header, budget.footer, budget.bates])
      expect(body).toContain(`${literal(stamp)} Tj`);
  }
  const annotations = array(page.get("Annots")).map(dict);
  const types = ["/Text"];
  if (step !== "source") types.push("/Link");
  if (step !== "source" && step !== "links") types.push("/Widget");
  expect(annotations.map((annot) => annot.get("Subtype"))).toEqual(types);
  expect(annotations[0].get("Contents")).toBe(literal(budget.note));
  expect(array(annotations[0].get("Rect"))).toEqual(["506", "306", "530", "330"]);

  // The overlay needs a local font in addition to both inherited fonts and /Properties.
  const resources = dict(page.get("Resources") ?? pages.get("Resources"));
  const fonts = dict(resources.get("Font"));
  expect(fonts.get("Body")).toBe("4 0 R");
  expect(fonts.get("Heading")).toBe("9 0 R");
  expect(fonts.has("VBates")).toBe(step === "bates");
  const memo = dict(dict(resources.get("Properties")).get("Memo"));
  expect(memo.get("ActualText")).toBe(literal(budget.resource));

  // /AF or the Filespec /F alone could still yield the correct SDK file list
  // when the actual EmbeddedFiles name-tree keys were changed by an edit.
  const embedded = dict(dict(catalog.get("Names")).get("EmbeddedFiles"));
  const names = array(embedded.get("Names"));
  const associated = array(catalog.get("AF"));
  expect(names.filter((_, i) => i % 2 === 0)).toEqual(files.map(literal));
  expect(names.filter((_, i) => i % 2 === 1)).toEqual(associated);
  expect(associated.map((ref) => dict(ref).get("F"))).toEqual(files.map(literal));
}

test("budget notes, file keys and inherited resources survive four incremental edits (#1570)", async ({
  page,
}) => {
  await page.goto("/");
  const session = await page.evaluateHandle(
    async ({ distBase, fixture }) => {
      const { editValuesPdfSteps }: typeof import("./pdf-edit-values-fixture.js") = await import(
        fixture
      );
      const api: typeof import("../../packages/core/src/index.js") = await import(
        `${distBase}index.js`
      );
      const revisions = await editValuesPdfSteps(distBase);
      const client = new api.PdfWorkerClient();
      await client.init(new URL("/vellum-assets/wasm", location.href).href);
      const read = async (step: Step) => {
        const bytes = revisions[step];
        const attachments = await api.extractPdfAttachments(bytes);
        const doc = await client.open(bytes, "budget.pdf");
        try {
          const links = await client.getPageLinks(0);
          const forms = await client.getFormFields(0);
          const texts = await client.getTextObjects(0);
          return {
            bytes: Array.from(bytes),
            pageCount: doc.pageCount,
            links: links.map(({ uri }) => uri),
            forms: forms.map(({ name, value }) => ({ name, value })),
            texts: texts.map(({ text }) => text),
            files: attachments.map(({ fileName, data }) => ({ fileName, bytes: Array.from(data) })),
          };
        } finally {
          await client.close();
        }
      };
      return { read, client };
    },
    { distBase, fixture },
  );
  try {
    for (const step of steps) {
      await test.step(step, async () => {
        const result = await session.evaluate(({ read }, step) => read(step), step);
        const files = [budget.original];
        if (step === "attachments" || step === "bates") files.push(budget.added);
        checkActiveValues(
          Uint8Array.from(result.bytes),
          step,
          files.map((f) => f.fileName),
        );
        expect(result.files).toEqual(
          files.map(({ fileName, content }) => ({
            fileName,
            bytes: Array.from(new TextEncoder().encode(content)),
          })),
        );
        expect(result.pageCount).toBe(1);
        expect(result.links).toEqual(step === "source" ? [] : [budget.uri]);
        expect(result.forms).toEqual(
          step === "source" || step === "links"
            ? []
            : [{ name: budget.field, value: budget.value }],
        );
        checkPageText(result.texts, step);
      });
    }
  } finally {
    await session.evaluate(({ client }) => client.dispose());
    await session.dispose();
  }
});
