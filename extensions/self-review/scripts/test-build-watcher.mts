import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    AgentReview, Delivery, ReviewService, ReviewSkills, SettingsService, Store, startReviewServer,
} from "../test/modules.mjs";

const checkoutRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../");
const repositoryRoot = await mkdtemp(path.join(os.tmpdir(), "self-review-build-watcher-"));
const extensionRoot = path.join(repositoryRoot, "extensions", "self-review");
const webRoot = path.join(extensionRoot, "dist", "web");
const styleFile = path.join(extensionRoot, "web", "styles.css");
const buildScript = path.join(repositoryRoot, ".build", "extensions", "self-review", "scripts", "build.mjs");

function runBuild() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [buildScript], { cwd: repositoryRoot, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (code === 0) resolve(undefined);
            else reject(new Error(`Build failed (${signal ?? code}).`));
        });
    });
}

function waitFor(predicate: () => boolean, message: string, timeoutMs = 5000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const startedAt = Date.now();
        const check = () => {
            if (predicate()) return resolve();
            if (Date.now() - startedAt >= timeoutMs) return reject(new Error(message));
            setTimeout(check, 25);
        };
        check();
    });
}

async function verifyBuildWatcher(): Promise<void> {
    const watcherDataRoot = path.join(repositoryRoot, ".build", "watcher-data");
    const store = new Store(watcherDataRoot);
    const service = new ReviewService({ store });
    const settings = new SettingsService({ store });
    const reviewSkills = new ReviewSkills({ store });
    const agentReview = new AgentReview({
        service,
        settings,
        reviewSkills,
        host: {
            id: () => undefined,
            send: async () => { throw new Error("The build watcher must not dispatch agent reviews."); },
            log: () => {},
            isBusy: () => false,
            sessionUsage: async () => ({ status: "unavailable" }),
            sessionActivity: async () => undefined,
            sessionStopped: async () => false,
        },
    });
    const delivery = new Delivery({ service, send: async () => "watcher", log: () => {}, reviewIds: () => [] });
    delivery.busy = null;
    const server = await startReviewServer({
        instanceId: "build-watch-regression",
        getReviewId: () => "build-watch-regression",
        service,
        delivery,
        settings,
        agentReview,
        reviewSkills,
        webRoot,
    });
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let pump: Promise<void> | undefined;
    const events: string[] = [];

    try {
        const eventsUrl = new URL(server.url);
        eventsUrl.pathname = "/api/events";
        const response = await fetch(eventsUrl, { signal: controller.signal });
        if (!response.ok || !response.body) throw new Error(`Could not connect to asset events (${response.status}).`);
        reader = response.body.getReader();
        pump = (async () => {
            const decoder = new TextDecoder();
            let buffer = "";
            for (;;) {
                const { value, done } = await reader.read();
                if (done) return;
                buffer += decoder.decode(value, { stream: true });
                let boundary;
                while ((boundary = buffer.indexOf("\n\n")) !== -1) {
                    const frame = buffer.slice(0, boundary);
                    buffer = buffer.slice(boundary + 2);
                    const event = /^event: ([^\r\n]+)/m.exec(frame)?.[1];
                    if (event) events.push(event);
                }
            }
        })();

        await waitFor(() => events.includes("hello"), "Canvas SSE hello was not received.");
        const dist = path.dirname(webRoot);
        const distFiles = await readdir(dist, { recursive: true, withFileTypes: true });
        const liveFiles = distFiles.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
        const originalStats = await Promise.all(liveFiles.map((file) => stat(file)));
        let finished = false;
        const build = runBuild().finally(() => { finished = true; });
        await Promise.all([build, (async () => {
            while (!finished) {
                await Promise.all(liveFiles.map((file) => stat(file)));
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        })()]);
        assert.deepEqual((await Promise.all(liveFiles.map((file) => stat(file)))).map((file) => file.mtimeMs),
            originalStats.map((file) => file.mtimeMs), "an identical rebuild does not touch live files");
        const renderer = await readFile(path.join(webRoot, "app.js"), "utf8");
        const rendererSource = await readFile(path.join(extensionRoot, "src", "web", "app.ts"), "utf8");
        const rendererMarker = "FOLDER_VIEW_ROW_BUDGET";
        if (!rendererSource.includes(rendererMarker) || !renderer.includes(rendererMarker)) {
            throw new Error("The generated browser asset does not contain the TypeScript renderer.");
        }
        const rendererResponse = await fetch(new URL("app.js", server.url));
        if (!rendererResponse.ok || !(await rendererResponse.text()).includes(rendererMarker)) {
            throw new Error("The server did not serve the generated TypeScript renderer.");
        }
        await new Promise((resolve) => setTimeout(resolve, 400));

        const previousAssetEvents = events.filter((event) => event === "assets").length;
        assert.equal(previousAssetEvents, 0, "an identical build does not reload the canvas");
        const marker = "/* changed source through the normal publisher */";
        await appendFile(styleFile, `\n${marker}\n`);
        await runBuild();
        await waitFor(
            () => events.filter((event) => event === "assets").length > previousAssetEvents,
            "The open canvas did not report an asset change after a build.",
        );
        const styles = await fetch(new URL("styles.css", server.url));
        assert.equal(styles.status, 200);
        assert.ok((await styles.text()).includes(marker), "the server serves the changed source after normal publication");
        console.log("Verified identical rebuilds preserve live files and changed-source builds hot reload the served stylesheet.");
    } finally {
        controller.abort();
        await reader?.cancel().catch(() => {});
        await server.close();
        await pump?.catch(() => {});
}
}

try {
    for (const relative of [
        "package.json", "tsconfig.node.json", "tsconfig.web.json",
        path.join(".github", "plugin", "marketplace.json"),
        path.join("extensions", "self-review"),
    ]) await cp(path.join(checkoutRoot, relative), path.join(repositoryRoot, relative), { recursive: true });
    const scripts = path.dirname(buildScript);
    await mkdir(scripts, { recursive: true });
    for (const file of ["build.mjs", "distribution-fingerprint.mjs", "publish-distribution.mjs"]) {
        await cp(path.join(checkoutRoot, ".build", "extensions", "self-review", "scripts", file), path.join(scripts, file));
    }
    await symlink(path.join(checkoutRoot, "node_modules"), path.join(repositoryRoot, "node_modules"),
        process.platform === "win32" ? "junction" : "dir");
    await verifyBuildWatcher();
} finally {
    await rm(repositoryRoot, { recursive: true, force: true });
}
