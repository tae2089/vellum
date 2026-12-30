import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRangeServer } from "../../../scripts/perf-bench-fixtures.mjs";

const fixture = Buffer.from("0123456789");

describe("benchmark PDF byte-range responses #4278", () => {
  let running: Awaited<ReturnType<typeof startRangeServer>>;

  beforeAll(async () => {
    running = await startRangeServer(fixture);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      running.server.close((error?: Error) => (error ? reject(error) : resolve()));
    });
  });

  it.each([
    ["bytes=-3", "bytes 7-9/10", "789"],
    ["bytes=2-4", "bytes 2-4/10", "234"],
    ["bytes=2-", "bytes 2-9/10", "23456789"],
    ["BYTES=2-999999999999999999999", "bytes 2-9/10", "23456789"],
    ["bytes=-999999999999999999999", "bytes 0-9/10", "0123456789"],
  ])("serves exactly %s", async (range, contentRange, body) => {
    const response = await fetch(running.url, { headers: { range } });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(contentRange);
    expect(response.headers.get("content-length")).toBe(String(body.length));
    expect(await response.text()).toBe(body);
  });

  it.each(["bytes=12-", "bytes=999999999999999999999-", "bytes=-0"])(
    "rejects unsatisfiable %s",
    async (range) => {
      const response = await fetch(running.url, { headers: { range } });
      expect(response.status).toBe(416);
      expect(response.headers.get("content-range")).toBe("bytes */10");
      expect(await response.text()).toBe("");
    },
  );

  it.each(["bytes=2-4,6-7", "bytes=2-4junk", "bytes=4-2", "items=2-4"])(
    "returns the full file for unsupported or malformed %s",
    async (range) => {
      const response = await fetch(running.url, { headers: { range } });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-range")).toBeNull();
      expect(await response.text()).toBe(fixture.toString());
    },
  );

  it("reports the full length to HEAD without serving a body", async () => {
    const response = await fetch(running.url, { method: "HEAD", headers: { range: "bytes=-3" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("10");
    expect(response.headers.get("content-range")).toBeNull();
    expect(await response.text()).toBe("");
  });
});
