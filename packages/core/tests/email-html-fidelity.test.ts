import { describe, expect, it } from "vitest";
import {
  EmailDocumentAdapter,
  sanitizeEmailHtml,
  stripHtmlToText,
} from "../src/adapters/email-adapter.js";

async function searchCount(html: string, query: string): Promise<number> {
  const bytes = new TextEncoder().encode(
    `Subject: Demo\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`,
  );
  const adapter = new EmailDocumentAdapter();
  await adapter.load({ bytes, fileName: "mail.eml", mimeType: "message/rfc822" }, {});
  return (await adapter.search(query)).matches.length;
}

describe("HTML email edits", () => {
  it("separates deleted and inserted values (#2497)", async () => {
    const html =
      "<p>Total: <del>250</del><ins>125</ins> USD</p><p>Route <s>East</s> <strike>North</strike> West</p>";
    expect(stripHtmlToText(html)).toBe("Total: ~~250~~++125++ USD\nRoute ~~East~~ ~~North~~ West");
    expect(await searchCount(html, "250125")).toBe(0);
    expect(await searchCount(html, "125")).toBe(1);
  });

  it.each([
    ["a<del></del>b <ins> </ins>c", "ab c"],
    ["a<del> b </del>c", "a ~~b~~ c"],
    ["<del><s>a</s>b</del>c", "~~ab~~c"],
    ["<del><p>a</p><p>b</p></del>c", "~~a~~\n~~b~~\nc"],
    ["<del><ul><li>a</li></ul></del>", "• ~~a~~"],
    ["a</del>b<del>c", "ab~~c~~"],
    ["<pre><del>a\n\nb</del>c</pre>", "~~a~~\n\n~~b~~c"],
    [
      '<del><a href="https://example.com/">https://example.com/</a></del>',
      "~~https://example.com/~~",
    ],
  ])("marks only visible edited text in %s (#2497)", (html, expected) => {
    expect(stripHtmlToText(html)).toBe(expected);
  });
});

describe("HTML email ordered lists", () => {
  it("follows li value and ol reversed (#2498)", async () => {
    const html =
      '<ol start="7"><li>Pack</li><li value="12">Ship</li><li>Deliver</li></ol><ol reversed><li>Third</li><li>Second</li><li>First</li></ol>';
    expect(stripHtmlToText(html)).toBe(
      "7. Pack\n12. Ship\n13. Deliver\n3. Third\n2. Second\n1. First",
    );
    expect(await searchCount(html, "12. Ship")).toBe(1);
  });

  it.each([
    ['<ol reversed start="10"><li>a<li value="5">b<li>c</ol>', "10. a\n5. b\n4. c"],
    [
      "<ol reversed><li>a<ol reversed><li>x</li><li>y</li></ol></li><li hidden>h</li><!-- <li> --><li>b</li></ol>",
      "2. a\n2. x\n1. y\n1. b",
    ],
    ['<ol start="x"><li value="y">a</li><li value="-1">b</li><li>c</li></ol>', "1. a\n-1. b\n0. c"],
  ])("numbers %s (#2498)", (html, expected) => {
    expect(stripHtmlToText(html)).toBe(expected);
  });
});

describe("HTML email images", () => {
  it("keeps alternative text in the body and search (#2499)", async () => {
    const html =
      '<p>Order <img alt="Approved" src="cid:approval"> today</p><p><img alt="Arrive at noon &amp; wait" src="cid:when"></p>';
    expect(stripHtmlToText(html)).toBe("Order Approved today\nArrive at noon & wait");
    expect(await searchCount(html, "Approved")).toBe(1);
  });

  it("adds nothing for decorative or unlabelled images (#2499)", () => {
    expect(stripHtmlToText('a <img alt="" src="x"> b <img alt src="y"><img src="z">')).toBe("a b");
  });

  it("uses alternative text as a link label (#2499)", () => {
    expect(stripHtmlToText('<a href="https://example.com/"><img alt="Home"></a>')).toBe(
      "Home (https://example.com/)",
    );
  });
});

describe("HTML email hidden content", () => {
  it("omits hidden and display:none text from body and search (#2500)", async () => {
    const html =
      '<div hidden>Draft only</div><div style="display:none">Preview text</div><p>Final invoice</p>';
    expect(stripHtmlToText(html)).toBe("Final invoice");
    expect(await searchCount(html, "Draft only")).toBe(0);
    expect(await searchCount(html, "Preview text")).toBe(0);
  });

  it.each([
    ['<div style="color:red; DISPLAY : None !important">x</div>y'],
    ['<div style="display:none!important;display:block">x</div>y'],
    ["<div style=\"background:url('a;b');display:none\">x</div>y"],
    ['<div style="display:&#110;one">x</div>y'],
    ['<div style="/* a;b */display:none">x</div>y'],
    ["<div style=\"content:'/*';display:none\">x</div>y"],
    ["<div hidden><div>x</div>x<br><img alt=x><p>x</div>y"],
    ["<div hidden><pre>x</div>y"],
    ["<p hidden>x<p>y"],
    ["<p hidden>x<div>y</div>"],
    ["<div><span hidden>x</div>y"],
    ["<div hidden><b>x</div>y</b>"],
    ["<b hidden>x<div>x</b>y</div>"],
    ["<b><div hidden>x</b>x</div>y"],
    ["<img hidden alt=x>y"],
    ["<div hidden><!-- </div> -->x<style></div></style>x</div>y"],
    ["<div hidden>x</p></section>x</div>y"],
  ])("hides exactly the hidden element in %s (#2500)", (html) => {
    expect(stripHtmlToText(html)).toBe("y");
  });

  it.each([
    ['<div style="display:block">y</div>'],
    ['<div style="display:none;display:block">y</div>'],
    ['<div hidden style="display:block">y</div>'],
    ['<div style="x-display:none">y</div>'],
    ['<div style="display:none-ish">y</div>'],
    ["<div style=\"content:'display:none'\">y</div>"],
    ["<div style=\"content:';display:none'\">y</div>"],
    ['<div style="/*display:none*/color:red">y</div>'],
    ['<div style="/* open; display:none">y</div>'],
    ["<div style=\"content:'/*';color:red\">y</div>"],
    ['<div data-hidden title="hidden" class=hidden>y</div>'],
    ['<div aria-hidden="true">y</div>'],
  ])("keeps the visible element in %s (#2500)", (html) => {
    expect(stripHtmlToText(html)).toBe("y");
  });

  it("drops hidden table cells and list items with their separators (#2500)", () => {
    expect(
      stripHtmlToText(
        "<table><tr><td>a<td hidden>x<td>b</tr><tr hidden><td>x<tr><td>c</table><ol><li>a<li hidden>x<li>b</ol>",
      ),
    ).toBe("a | b\nc\n1. a\n2. b");
  });

  it("stays linear on deeply unbalanced markup (#2500)", () => {
    const make = (n: number) => `${"<i>".repeat(n)}${"</b></i><div>".repeat(n)}`;
    const small = sanitizeEmailHtml(make(1_000)).steps;
    expect(sanitizeEmailHtml(make(4_000)).steps / small).toBeLessThan(5);
  });
});
