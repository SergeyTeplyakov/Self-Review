import { appendFile, cp, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    AgentReview, Delivery, ReviewService, ReviewSkills, SettingsService, Store, startReviewServer,
} from "../test/modules.mjs";
import { runWithCleanup } from "./check-cleanup.mjs";
import { createWatcherFixture, watcherDistribution } from "./watcher-fixture.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../");
const extensionRoot = path.join(repositoryRoot, "extensions", "self-review");
const buildScript = path.join(repositoryRoot, ".build", "extensions", "self-review", "scripts", "build.mjs");

function runBuild(fixtureRoot: string) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [buildScript, "--watcher-fixture", fixtureRoot], { cwd: repositoryRoot, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (code === 0) resolve(undefined);
            else reject(new Error(`Build failed (${signal ?? code}).`));
        });
    });
}

const transientRemovalErrors = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"]);

// rm's own maxRetries applies again at every directory level, so a lasting lock d levels
// deep costs (maxRetries + 1) ** d attempts. Retry the whole removal to keep the budget fixed.
async function removeFixture(root: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await rm(root, { recursive: true, force: true });
        } catch (error) {
            const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
            if (attempt > 2 || code === undefined || !transientRemovalErrors.has(code)) throw error;
            await new Promise((resolve) => setTimeout(resolve, attempt * 100));
        }
    }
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

export async function checkBuildWatcher(fixtureRoot: string, beforeCleanup?: (styleFile: string) => void) {
    const fixtureDist = watcherDistribution(repositoryRoot, fixtureRoot);
    const sourceRoot = path.join(fixtureRoot, "source");
    const webRoot = path.join(fixtureDist, "web");
    const styleFile = path.join(webRoot, "styles.css");
    const sourceStyleFile = path.join(sourceRoot, "extensions", "self-review", "web", "styles.css");
    const store = new Store(path.join(fixtureRoot, "data"));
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
    let server: Awaited<ReturnType<typeof startReviewServer>> | undefined;
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let pump: Promise<void> | undefined;
    const events: string[] = [];
    await runWithCleanup(async () => {
        for (const relative of [
            "package.json", "tsconfig.node.json", "tsconfig.web.json",
            path.join(".github", "plugin", "marketplace.json"),
            path.join("extensions", "self-review"),
        ]) await cp(path.join(repositoryRoot, relative), path.join(sourceRoot, relative), {
            recursive: true,
            filter: (file) => file !== path.join(extensionRoot, "dist"),
        });
        await symlink(path.join(repositoryRoot, "node_modules"), path.join(sourceRoot, "node_modules"),
            process.platform === "win32" ? "junction" : "dir");
        await cp(path.join(extensionRoot, "dist"), fixtureDist, { recursive: true });
        server = await startReviewServer({
            instanceId: "build-watch-regression",
            getReviewId: () => "build-watch-regression",
            service,
            delivery,
            settings,
            agentReview,
            reviewSkills,
            webRoot,
        });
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
        const distFiles = await readdir(fixtureDist, { recursive: true, withFileTypes: true });
        const liveFiles = distFiles.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
        const originalStats = await Promise.all(liveFiles.map((file) => stat(file)));
        let finished = false;
        const build = runBuild(fixtureRoot).finally(() => { finished = true; });
        await Promise.all([build, (async () => {
            while (!finished) {
                await Promise.all(liveFiles.map((file) => stat(file)));
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        })()]);
        assert.deepEqual((await Promise.all(liveFiles.map((file) => stat(file)))).map((file) => file.mtimeMs),
            originalStats.map((file) => file.mtimeMs), "an identical rebuild does not touch live files");
        const renderer = await readFile(path.join(webRoot, "app.js"), "utf8");
        const rendererSource = await readFile(path.join(sourceRoot, "extensions", "self-review", "src", "web", "app.ts"), "utf8");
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
        await appendFile(sourceStyleFile, `\n${marker}\n`);
        await runBuild(fixtureRoot);
        await waitFor(
            () => events.filter((event) => event === "assets").length > previousAssetEvents,
            "The open canvas did not report an asset change after a build.",
        );
        const styles = await fetch(new URL("styles.css", server.url));
        assert.equal(styles.status, 200);
        assert.ok((await styles.text()).includes(marker), "the server serves the changed source after normal publication");
        beforeCleanup?.(styleFile);
        console.log("Verified identical rebuilds preserve live files and changed-source builds hot reload the served stylesheet.");
    }, [
        async () => {
            controller.abort();
            await reader?.cancel().catch(() => {});
            await server?.close();
            await pump?.catch(() => {});
        },
        () => rm(path.join(sourceRoot, "node_modules"), { force: true }),
        // A lasting lock can prevent cleanup, but cannot strand edits in tracked output.
        () => removeFixture(fixtureRoot),
    ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    await checkBuildWatcher(createWatcherFixture(repositoryRoot));
}
