import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { startBenchmarkDemo } from "../../../scripts/perf-bench-server.mjs";

it("starts its own PDF benchmark demo while another server is running #4279", async () => {
  const unrelated = createServer((_request, response) => response.end("Unrelated static server"));
  const listening = once(unrelated, "listening");
  unrelated.listen(5173, "127.0.0.1");
  try {
    await listening;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    const available = once(unrelated, "listening");
    unrelated.listen(0, "127.0.0.1");
    await available;
  }

  const unrelatedUrl = `http://127.0.0.1:${(unrelated.address() as AddressInfo).port}`;
  let demo: Awaited<ReturnType<typeof startBenchmarkDemo>> | undefined;
  try {
    demo = await startBenchmarkDemo();
    expect(demo.url).not.toBe(unrelatedUrl);
    expect(new URL(demo.url).port).not.toBe("5173");
    const html = await fetch(demo.url);
    expect(html.status).toBe(200);
    expect(html.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(await html.text()).toContain("<title>Vellum React Demo</title>");
    await demo.close();
    const closedUrl = demo.url;
    demo = undefined;
    await expect(fetch(closedUrl)).rejects.toThrow();
    expect(await (await fetch(unrelatedUrl)).text()).toBe("Unrelated static server");
  } finally {
    await demo?.close();
    await new Promise<void>((resolve, reject) => {
      unrelated.close((error) => (error ? reject(error) : resolve()));
      unrelated.closeAllConnections();
    });
  }
});
