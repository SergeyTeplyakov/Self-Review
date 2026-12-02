// Prototype question: how should an agent review's metrics and comment hierarchy be presented?
// Three independent layouts live on one route and switch with ?variant=A|B|C.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const htmlPath = path.join(root, "docs", "screenshots", "agent-review-prototype.html");
const clientPath = path.join(root, ".build", "docs", "screenshots", "agent-review-prototype-ui.mjs");

createServer(async (request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/agent-review-prototype-ui.mjs") {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(await readFile(clientPath));
        return;
    }
    if (pathname !== "/") {
        response.writeHead(404);
        response.end("Not found");
        return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(await readFile(htmlPath));
}).listen(4179, "127.0.0.1", () => {
    console.log("Agent review prototype: http://127.0.0.1:4179/?variant=A");
});
