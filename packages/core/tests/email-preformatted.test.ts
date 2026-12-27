import { describe, expect, it } from "vitest";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { buildSyntheticMsg, encodeUtf16LeZ } from "./helpers/synthetic-msg.js";

interface DrawnLine {
  text: string;
  mono: boolean;
}

async function draw(bytes: Uint8Array, fileName = "mail.eml"): Promise<DrawnLine[]> {
  const adapter = new EmailDocumentAdapter();
  await adapter.load({ bytes, fileName, mimeType: "" }, {});
  const drawn: DrawnLine[] = [];
  const ctx = {
    font: "",
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    fillRect() {},
    fillText(text: string) {
      drawn.push({ text, mono: /monospace/.test(ctx.font) });
    },
  };
  const canvas = { style: {}, width: 0, height: 0, getContext: () => ctx };
  await adapter.renderPage(0, canvas as unknown as HTMLCanvasElement, {
    scale: 1,
    devicePixelRatio: 1,
  });
  return drawn.slice(drawn.findIndex((line) => line.text === "---") + 1);
}

const encode = (text: string) => new TextEncoder().encode(text);
const html = (body: string) =>
  encode(`Subject: Demo\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${body}`);
const mono = (text: string): DrawnLine => ({ text, mono: true });
const prose = (text: string): DrawnLine => ({ text, mono: false });

describe("preformatted HTML email text (#2501)", () => {
  it("draws pre lines in a fixed-width font and the rest normally", async () => {
    const body = "<pre>name    cost\r\nA       200\r\nB       300</pre><p>Done</p>";
    expect(await draw(html(body))).toEqual([
      mono("name    cost"),
      mono("A       200"),
      mono("B       300"),
      prose("Done"),
    ]);
  });

  it("keeps the first line's indentation and later lines aligned with it", async () => {
    expect(await draw(html("<pre>\n    cost\nA   200\n</pre>"))).toEqual([
      mono("    cost"),
      mono("A   200"),
    ]);
  });

  it("tracks pre lines after collapsed blank lines", async () => {
    expect(await draw(html("<p>Intro</p><pre>a\n\n\n\nb&#13;&#10;c</pre>end"))).toEqual([
      prose("Intro"),
      mono("a"),
      prose(""),
      mono("b"),
      mono("c"),
      prose("end"),
    ]);
  });

  it("expands tabs to eight-column stops", async () => {
    expect(await draw(html("<pre>ab\tc\n\td</pre>"))).toEqual([
      mono("ab      c"),
      mono("        d"),
    ]);
  });

  it("follows pre lines across joined body parts", async () => {
    const part = (type: string, text: string) => `--b\r\nContent-Type: ${type}\r\n\r\n${text}\r\n`;
    const bytes = encode(
      `Subject: Demo\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n${part("text/plain", "\r\none\r\ntwo")}${part("text/html", "<pre>a  b</pre>")}--b--`,
    );
    expect(await draw(bytes)).toEqual([prose("one"), prose("two"), prose(""), mono("a  b")]);
  });

  it("applies to MSG HTML bodies", async () => {
    const bytes = buildSyntheticMsg([
      { name: "__substg1.0_1013001F", data: encodeUtf16LeZ("<p>x</p><pre>a  b</pre>") },
    ]);
    expect(await draw(bytes, "mail.msg")).toEqual([prose("x"), mono("a  b")]);
  });
});
