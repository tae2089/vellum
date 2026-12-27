import net from "node:net";
import path from "node:path";
import { createServer, type Plugin, preview, type ViteDevServer } from "vite";

export type DemoFramework = "react" | "vue";
export type DemoServerMode = "dev" | "preview";

export interface IsolatedDemoServer {
  framework: DemoFramework;
  mode: DemoServerMode;
  url: string;
  port: number;
  close(): Promise<void>;
}

export interface IsolatedServerOptions {
  framework: DemoFramework;
  mode: DemoServerMode;
  injectFaultPath?: string;
  faultStatus?: number;
  faultMessage?: string;
}

const activeServers = new Set<IsolatedDemoServer>();
let cleanupInstalled = false;

function installProcessCleanup(): void {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  const shutdownAll = () => {
    for (const server of activeServers) {
      void server.close();
    }
  };
  process.once("SIGINT", shutdownAll);
  process.once("SIGTERM", shutdownAll);
  process.once("beforeExit", shutdownAll);
}

function createFaultPlugin(options: IsolatedServerOptions): Plugin | null {
  const faultPath = options.injectFaultPath;
  if (!faultPath) return null;
  const status = options.faultStatus ?? 500;
  const message = options.faultMessage ?? "Synthetic isolated server fault";
  const attach = (server: Pick<ViteDevServer, "middlewares">) => {
    server.middlewares.use((req, res, next) => {
      const reqPath = (req.url ?? "/").split("?")[0];
      if (reqPath === faultPath) {
        res.statusCode = status;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(message);
        return;
      }
      next();
    });
  };
  return {
    name: "vellum-isolated-fault-injector",
    configureServer: attach,
    configurePreviewServer: attach,
  };
}

function extractPort(address: unknown): number {
  if (address && typeof address === "object" && "port" in address) {
    const port = (address as { port?: unknown }).port;
    if (typeof port === "number") return port;
  }
  return 0;
}

function allocateFreePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, host, () => {
      const port = extractPort(probe.address());
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function allocateNonDefaultPort(): Promise<number> {
  for (let i = 0; i < 10; i++) {
    const port = await allocateFreePort();
    if (port > 0 && port !== 5173 && port !== 5174) return port;
  }
  throw new Error("Could not allocate an isolated non-default port.");
}

async function startOnce(options: IsolatedServerOptions): Promise<IsolatedDemoServer> {
  const root = path.resolve(`apps/demo-${options.framework}`);
  const configFile = path.join(root, "vite.config.ts");
  const faultPlugin = createFaultPlugin(options);
  const plugins = faultPlugin ? [faultPlugin] : [];
  // Vite 6 treats `server.port: 0` as falsy and falls back to 5173; allocate explicitly.
  const requestedPort = await allocateNonDefaultPort();

  let closed = false;
  let port = requestedPort;
  let closeImpl: () => Promise<void>;

  if (options.mode === "dev") {
    const server = await createServer({
      root,
      configFile,
      logLevel: "silent",
      plugins,
      server: {
        host: "127.0.0.1",
        port: requestedPort,
        strictPort: true,
        hmr: false,
      },
    });
    await server.listen();
    port = extractPort(server.httpServer?.address()) || requestedPort;
    closeImpl = () => server.close();
  } else {
    const server = await preview({
      root,
      configFile,
      logLevel: "silent",
      plugins,
      preview: {
        host: "127.0.0.1",
        port: requestedPort,
        strictPort: true,
      },
    });
    port = extractPort(server.httpServer.address()) || requestedPort;
    closeImpl = () =>
      new Promise<void>((resolve) => {
        server.httpServer.close(() => resolve());
      });
  }

  const handle: IsolatedDemoServer = {
    framework: options.framework,
    mode: options.mode,
    url: `http://127.0.0.1:${port}/`,
    port,
    async close() {
      if (closed) return;
      closed = true;
      activeServers.delete(handle);
      await closeImpl();
    },
  };
  activeServers.add(handle);
  return handle;
}

export async function startIsolatedDemoServer(
  options: IsolatedServerOptions,
): Promise<IsolatedDemoServer> {
  installProcessCleanup();
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await startOnce(options);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/already in use|EADDRINUSE/i.test(msg)) throw err;
    }
  }
  throw lastError;
}

export function isPortOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const done = (open: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(300);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}
