import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assets = new Map([
  ["", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
  ["demo.js", { file: "demo.js", type: "text/javascript; charset=utf-8" }],
]);
export async function startPreview(): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const name = pathname.startsWith("/guide/") ? pathname.slice("/guide/".length) : pathname.slice(1);
    const asset = assets.get(name);
    if (!asset || (request.method !== "GET" && request.method !== "HEAD")) {
      response.writeHead(404).end("Not found");
      return;
    }
    void readFile(path.join(root, asset.file)).then(content => {
      response.writeHead(200, {
        "Content-Type": asset.type,
        "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    }).catch(() => response.writeHead(500).end("Build the guide first."));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Preview has no TCP address");
  return { server, url: `http://127.0.0.1:${address.port}/guide/` };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { server, url } = await startPreview();
  console.log(`Agentic review simulation: ${url}\nLocal files only. Ctrl+C stops the preview.`);
  process.once("SIGINT", () => server.close());
  process.once("SIGTERM", () => server.close());
}
