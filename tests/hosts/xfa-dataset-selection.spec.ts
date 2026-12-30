import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { buildXfaPdf } from "../../packages/core/tests/xfa-pdf-fixture";

test("saving an XFA PDF updates the dataset without editing template sample data #4200", async ({
  page,
}) => {
  const namespace = "http://www.xfa.org/schema/xfa-data/1.0/";
  const example = "<template><data><a>Demo</a></data></template>";
  const dataset = `<xfa:datasets xmlns:xfa="${namespace}"><xfa:data><a>Real</a></xfa:data></xfa:datasets>`;
  const sources = [example + dataset, dataset + example].map((body) =>
    Array.from(buildXfaPdf(`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">${body}</xdp:xdp>`)),
  );

  await page.goto("/");
  const observed = await page.evaluate(
    async ({ url, namespace, sources }) => {
      const { extractXfaXmlFromPdf, parseXfaXml, saveXfaValuesToPdf } = await import(url);
      return sources.map((source) => {
        const pdf = Uint8Array.from(source);
        const originalXml = extractXfaXmlFromPdf(pdf) ?? "";
        const updatedPdf = saveXfaValuesToPdf(pdf, { a: "N" }).bytes;
        const updatedXml = extractXfaXmlFromPdf(updatedPdf) ?? "";
        const xml = new DOMParser().parseFromString(updatedXml, "application/xml");
        const blocks = xml.getElementsByTagNameNS(namespace, "data");
        return {
          original: parseXfaXml(originalXml).fields.map((field: { value: string }) => field.value),
          updated: parseXfaXml(updatedXml).fields.map((field: { value: string }) => field.value),
          template: xml.querySelector("template > data > a")?.textContent,
          dataset: blocks[0]?.querySelector("a")?.textContent,
          datasetCount: blocks.length,
          validXml: xml.querySelector("parsererror") === null,
        };
      });
    },
    { url: `/@fs/${resolve("packages/core/dist/index.js")}`, namespace, sources },
  );

  const expected = {
    original: ["Real"],
    updated: ["N"],
    template: "Demo",
    dataset: "N",
    datasetCount: 1,
    validXml: true,
  };
  expect(observed).toEqual([expected, expected]);
});
