import { buildValidSrgbIccProfile } from "../../packages/core/dist/pdfa-icc-profile.js";

const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>`;

// All streams, including the ASCIIHex-encoded ICC profile, contain only ASCII.
function stream(data: string, fields = ""): string {
  return `<< ${fields} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

/** The mode names describe the SDK's eight checks, not a PDF/A or PDF/UA certification. */
export function complianceFixture(mode: "pass" | "fail" | "no-figures" = "pass"): Uint8Array {
  const metadata = mode === "fail" ? "" : "/Lang (en-US) /Metadata 7 0 R /OutputIntents [8 0 R]";
  const alt = mode === "pass" ? "/Alt (Three ascending bars)" : "";
  const role = mode === "no-figures" ? "Sect" : "Figure";
  const content = [
    `/${role} << /MCID 0 >> BDC`,
    "0.94 0.96 1 rg 0 0 320 240 re f",
    "0.08 0.23 0.47 rg 44 40 64 48 re f",
    "0.12 0.40 0.73 rg 128 40 64 104 re f",
    "0.04 0.57 0.53 rg 212 40 64 160 re f",
    "EMC",
  ].join("\n");
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot 5 0 R ${metadata} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << >> /Contents 4 0 R /StructParents 0 >>",
    stream(content),
    "<< /Type /StructTreeRoot /K [6 0 R] /ParentTree << /Nums [0 [6 0 R]] >> /ParentTreeNextKey 1 >>",
    `<< /Type /StructElem /S /${role} /P 5 0 R /Pg 3 0 R /K 0 ${alt} >>`,
  ];
  if (metadata) {
    const hex = Array.from(buildValidSrgbIccProfile(), (v) => v.toString(16).padStart(2, "0"));
    objects.push(
      stream(xmp, "/Type /Metadata /Subtype /XML"),
      "<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB) /DestOutputProfile 9 0 R >>",
      stream(`${hex.join("")}>`, "/N 3 /Alternate /DeviceRGB /Filter /ASCIIHexDecode"),
    );
  }

  let pdf = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    rows.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${rows.length}\n${rows.join("")}trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
