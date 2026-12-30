import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

export function startBenchmarkDemo() {
  const root = fileURLToPath(new URL("../apps/demo-react/", import.meta.url));
  return startBenchmarkServer({ root });
}

export async function startBenchmarkServer(config) {
  const vite = await createViteServer({
    ...config,
    server: { ...config.server, middlewareMode: true, hmr: false },
  });
  const http = createHttpServer(vite.middlewares);

  try {
    const listening = once(http, "listening");
    http.listen(0, "127.0.0.1");
    await listening;
  } catch (error) {
    await vite.close();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${http.address().port}`,
    async close() {
      const closed = new Promise((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
      });
      http.closeAllConnections();
      await Promise.all([closed, vite.close()]);
    },
  };
}
