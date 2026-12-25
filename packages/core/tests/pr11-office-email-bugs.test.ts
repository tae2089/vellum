import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { decodeBytesWithCharset } from "../src/adapters/email-mime-decode.js";
import { parseEmailBytes, stripHtmlToText } from "../src/adapters/email-parser.js";
import { findPageTextMatches } from "../src/adapters/office-adapter.js";
import { parseOoxmlChartXml } from "../src/adapters/office-charts-omml.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../src/adapters/office-omml.js";
import { buildPptxSlideSpans } from "../src/adapters/pptx/pptx-renderer.js";
import { parseOptionalTransform, walkShapeTree } from "../src/adapters/pptx/pptx-shapes.js";

const ENC = new TextEncoder();

describe("PR 11 — Email, MSG, DOCX/PPTX soft-wrap search, PPTX geometry/crop/group, Charts & OMML", () => {
  it("#924 handles empty plain + HTML, multipart/related dedup, and inline non-text attachments", () => {
    const eml1 = [
      "Subject: Alt Empty",
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "   ",
      "--b1",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>REAL_HTML_BODY</p>",
      "--b1--",
    ].join("\r\n");
    expect(parseEmailBytes(ENC.encode(eml1)).bodyText).toBe("REAL_HTML_BODY");

    const eml2 = [
      "Subject: Alt Related",
      'Content-Type: multipart/alternative; boundary="b2"',
      "",
      "--b2",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "UNIQUE_BODY_TEXT",
      "--b2",
      'Content-Type: multipart/related; boundary="r2"',
      "",
      "--r2",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>UNIQUE_BODY_TEXT</p>",
      "--r2--",
      "--b2--",
    ].join("\r\n");
    const parsed2 = parseEmailBytes(ENC.encode(eml2));
    expect(parsed2.bodyText.match(/UNIQUE_BODY_TEXT/g)).toHaveLength(1);

    const eml3 = [
      "Subject: Inline Attachments",
      'Content-Type: multipart/mixed; boundary="m3"',
      "",
      "--m3",
      "Content-Type: text/plain",
      "",
      "Hello",
      "--m3",
      "Content-Type: text/csv",
      'Content-Disposition: inline; filename="data.csv"',
      "",
      "a,b\n1,2",
      "--m3",
      'Content-Type: text/calendar; name="invite.ics"',
      "",
      "BEGIN:VCALENDAR",
      "--m3--",
    ].join("\r\n");
    const names = parseEmailBytes(ENC.encode(eml3)).attachments.map((a) => a.filename);
    expect(names).toContain("data.csv");
    expect(names).toContain("invite.ics");
  });

  it("#928 decodes HTML entities, meta charset, iso-2022-kr, base64+footer, and collapses HTML newlines", () => {
    expect(stripHtmlToText("<p>A &middot; &euro;10 &ldquo;hi&rdquo; &rarr;\nnext line</p>")).toBe(
      "A · €10 “hi” → next line",
    );
    // ISO-2022-KR for "가나" = ESC $ ) C SO 0x30 0x21 0x33 0x2A SI
    const isoBytes = new Uint8Array([0x1b, 0x24, 0x29, 0x43, 0x0e, 0x30, 0x21, 0x33, 0x2a, 0x0f]);
    expect(decodeBytesWithCharset(isoBytes, "iso-2022-kr")).toBe("가나");

    const b64Eml = [
      "Subject: B64 Footer",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      btoa("Hello base64 body"),
      "-- ",
      "Mailing list footer",
    ].join("\r\n");
    const p = parseEmailBytes(ENC.encode(b64Eml));
    expect(p.bodyText).toContain("Hello base64 body");
    expect(p.bodyText).toContain("Mailing list footer");

    // EUC-KR bytes for "가나" inside HTML <meta charset="euc-kr">
    const metaBytes = new Uint8Array([
      ...ENC.encode('Subject: Meta\r\nContent-Type: text/html\r\n\r\n<meta charset="euc-kr"><p>'),
      0xb0,
      0xa1,
      0xb3,
      0xaa,
      ...ENC.encode("</p>"),
    ]);
    expect(parseEmailBytes(metaBytes).bodyText).toContain("가나");
  });

  it("#1024 finds every adjacent bigram across soft-wrapped lines in EML, DOCX, and PPTX", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `단어${i + 1}`);
    const paragraph = words.join(" ");

    // EML
    const emlAdapter = new EmailDocumentAdapter();
    await emlAdapter.load(
      {
        bytes: ENC.encode(
          `Subject: Wrap\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${paragraph}`,
        ),
        fileName: "wrap.eml",
        mimeType: "message/rfc822",
        size: 0,
      },
      {},
    );
    let emlFound = 0;
    for (let i = 0; i < words.length - 1; i++) {
      const q = `${words[i]} ${words[i + 1]}`;
      const r = await emlAdapter.search(q);
      if (r.matches.length > 0) emlFound += 1;
    }
    expect(emlFound).toBe(59);

    // DOCX
    const docxLayout = layoutDocxDocument({
      pageSetup: {
        widthPt: 595,
        heightPt: 842,
        marginTop: 48,
        marginRight: 48,
        marginBottom: 48,
        marginLeft: 48,
      },
      blocks: [
        {
          kind: "paragraph",
          align: "left",
          spaceBefore: 0,
          spaceAfter: 0,
          indentLeft: 0,
          headingLevel: null,
          runs: [
            {
              text: paragraph,
              style: {
                bold: false,
                italic: false,
                underline: false,
                strike: false,
                fontSize: 12,
                color: "#000000",
                highlight: null,
                fontFamily: "sans-serif",
              },
            },
          ],
        },
      ],
    });
    const docxPage = docxLayout.pages[0];
    expect(docxPage).toBeDefined();
    let docxFound = 0;
    for (let i = 0; i < words.length - 1; i++) {
      const q = `${words[i]} ${words[i + 1]}`;
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      if (findPageTextMatches(0, docxPage?.fullText ?? "", docxPage?.spans ?? [], re).length > 0) {
        docxFound += 1;
      }
    }
    expect(docxFound).toBe(59);

    // Also verify DocxDocumentAdapter import stays clean
    expect(typeof DocxDocumentAdapter).toBe("function");
    expect(typeof buildStoredZip).toBe("function");

    // PPTX
    const slideRes = buildPptxSlideSpans(
      {
        slideIndex: 0,
        title: "Wrap",
        backgroundColor: "#ffffff",
        images: [],
        tables: [],
        textBoxes: [
          {
            x: 20,
            y: 20,
            width: 180,
            height: 400,
            paragraphs: [
              { text: paragraph, fontSize: 12, bold: false, color: "#000000", align: "left" },
            ],
          },
        ],
      },
      720,
      540,
    );
    let pptxFound = 0;
    for (let i = 0; i < words.length - 1; i++) {
      const q = `${words[i]} ${words[i + 1]}`;
      if (slideRes.fullText.includes(q)) pptxFound += 1;
    }
    expect(pptxFound).toBe(59);
  });

  it("#1025 preserves exact dimensions for thin dividers and 0-height/width connectors", () => {
    const divider = parseOptionalTransform(
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="7620000" cy="25400"/></a:xfrm></p:spPr>',
    );
    expect(divider?.width).toBeCloseTo(600, 1);
    expect(divider?.height).toBeCloseTo(2, 1);

    const hLine = parseOptionalTransform(
      '<p:spPr><a:xfrm><a:off x="0" y="127000"/><a:ext cx="1270000" cy="0"/></a:xfrm></p:spPr>',
    );
    expect(hLine?.height).toBe(0);

    const vLine = parseOptionalTransform(
      '<p:spPr><a:xfrm><a:off x="127000" y="0"/><a:ext cx="0" cy="1270000"/></a:xfrm></p:spPr>',
    );
    expect(vLine?.width).toBe(0);

    const dot = parseOptionalTransform(
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="50800" cy="50800"/></a:xfrm></p:spPr>',
    );
    expect(dot?.width).toBeCloseTo(4, 1);
    expect(dot?.height).toBeCloseTo(4, 1);
  });

  it("#1026 parses a:srcRect image cropping and propagates group rotation", () => {
    const xml = `<p:spTree>
      <p:grpSp>
        <p:grpSpPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="2540000" cy="2540000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="2540000"/></a:xfrm></p:grpSpPr>
        <p:pic>
          <p:blipFill><a:blip r:embed="rId1"/><a:srcRect l="25000" r="25000" t="0" b="0"/></p:blipFill>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>
        </p:pic>
      </p:grpSp>
    </p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map([["rId1", "ppt/media/img1.png"]]),
      chartMap: new Map(),
      theme: new Map(),
      slideNumber: 1,
    });
    expect(out.images).toHaveLength(1);
    expect(out.images[0]?.srcRect).toEqual({ l: 0.25, t: 0, r: 0.25, b: 0 });
    expect(out.images[0]?.rot).toBe(90);
  });

  it("#1027 flags unsupported charts, parses combo series, and ignores axis titles as chart title", () => {
    const donut = parseOoxmlChartXml(
      "<c:chartSpace><c:chart><c:plotArea><c:doughnutChart><c:ser><c:val><c:v>10</c:v></c:val></c:ser></c:doughnutChart><c:catAx><c:title><c:tx><c:rich><a:p><a:r><a:t>Month</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx></c:plotArea></c:chart></c:chartSpace>",
    );
    expect(donut.type).toBe("unsupported");
    expect(donut.unsupportedType).toBe("doughnutChart");
    expect(donut.title).toBeUndefined();

    const combo = parseOoxmlChartXml(
      '<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Sales &amp; Margin</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="bar"/><c:grouping val="stacked"/><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:val><c:v>100</c:v></c:val></c:ser></c:barChart><c:lineChart><c:ser><c:tx><c:v>Margin</c:v></c:tx><c:val><c:v>20</c:v></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>',
    );
    expect(combo.title).toBe("Sales & Margin");
    expect(combo.barDir).toBe("bar");
    expect(combo.grouping).toBe("stacked");
    expect(combo.series[0]?.seriesType).toBe("bar");
    expect(combo.series[1]?.seriesType).toBe("line");
  });

  it("#1028 parenthesizes multi-char scripts, parses m:func, and keeps unsupported math text", () => {
    expect(
      formatOmmlToPlainText(
        parseOmmlMath(
          "<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>n+1</m:t></m:r></m:sup></m:sSup><m:r><m:t>=2</m:t></m:r></m:oMath>",
        ),
      ),
    ).toBe("x^(n+1)=2");

    expect(
      formatOmmlToPlainText(
        parseOmmlMath(
          "<m:oMath><m:sSub><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sub><m:r><m:t>i,j</m:t></m:r></m:sub></m:sSub></m:oMath>",
        ),
      ),
    ).toBe("a_(i,j)");

    expect(
      formatOmmlToPlainText(
        parseOmmlMath(
          "<m:oMath><m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func></m:oMath>",
        ),
      ),
    ).toBe("sin(x)");

    expect(
      formatOmmlToPlainText(
        parseOmmlMath("<m:oMath><m:acc><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>"),
      ),
    ).toContain("x");
  });
});
