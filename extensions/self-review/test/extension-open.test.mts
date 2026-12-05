import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Review } from "../src/lib/review-service.mjs";
import { host, registerTestHost } from "./provider-host.mjs";

// The extension stores data under the user's home directory; point it at a temporary one before loading anything.
const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "mr-extension-open-")));
process.env.HOME = tmp;
process.env.USERPROFILE = tmp;

registerTestHost();

const { runGit, Store, defaultDataRoot, ReviewService, computeReviewId, loadExtension } = await import("./modules.mjs");
const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args]);

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

after(async () => {
    await rm(tmp, { recursive: true, force: true });
});

test("reply action schema accepts a suggested general instruction destination", async () => {
    await loadExtension();
    const canvas = required(host.canvases[0]);
    const reply = required(canvas.actions?.find((action) => action.name === "reply"));
    const inputSchema = reply.inputSchema as {
        properties?: {
            lessons?: {
                items?: {
                    properties?: {
                        destination?: {
                            properties?: {
                                kind?: { enum?: string[] };
                                pathPrefix?: unknown;
                                instructionRoot?: unknown;
                                language?: unknown;
                                applyTo?: unknown;
                            };
                            required?: string[];
                            additionalProperties?: boolean;
                        };
                    };
                };
            };
        };
    };
    const destination = inputSchema.properties?.lessons?.items?.properties?.destination;
    assert.deepEqual(destination?.required, ["kind"]);
    assert.deepEqual(destination?.properties && Object.keys(destination.properties).sort(), ["applyTo", "instructionRoot", "kind", "language", "pathPrefix"]);
    assert.ok(destination?.properties?.kind?.enum?.includes("general"));
    assert.ok(destination?.properties?.kind?.enum?.includes("language"));
    assert.equal(destination?.additionalProperties, false);
});

test("opening without a review or repository shows the session's checkout", async () => {
    const checkout = async (name: string) => {
        const repo = path.join(tmp, name);
        await runGit(tmp, ["init", "-q", "-b", "main", repo]);
        await mkdir(path.join(repo, "src"));
        await writeFile(path.join(repo, "src", "a.ts"), "base\n");
        await git(repo, "add", ".");
        await git(repo, "commit", "-q", "-m", "base");
        return repo;
    };
    const first = await checkout("first-checkout");
    const second = await checkout("second-checkout");
    await loadExtension();
    const canvas = required(host.canvases[0]);
    const store = new Store(defaultDataRoot());
    const instanceId = "shared-panel";
    const shown = async () => {
        const reviewId = required(await store.getInstanceContext(instanceId)).reviewId;
        return { reviewId, repoRoot: path.resolve(required(await store.readReview(reviewId)).repoRoot).toLowerCase() };
    };
    const rootOf = (repo: string) => path.resolve(repo).toLowerCase();
    try {
        await canvas.open({ instanceId, input: { repoPath: first, paths: ["src"], scope: "pending" }, session: { workingDirectory: first } });
        const filtered = (await shown()).reviewId;
        await canvas.open({ instanceId, input: {}, session: { workingDirectory: path.join(first, "src") } });
        assert.equal((await shown()).reviewId, filtered, "reopening from the same checkout keeps its scope and filters");

        await canvas.open({ instanceId, input: {}, session: { workingDirectory: second } });
        assert.equal((await shown()).repoRoot, rootOf(second), "an open panel follows the session's checkout");

        await canvas.onClose?.({ instanceId });
        await canvas.open({ instanceId, input: {}, session: { workingDirectory: first } });
        assert.equal((await shown()).repoRoot, rootOf(first), "a persisted mapping to another checkout is not reused");

        await canvas.open({ instanceId, input: { reviewId: filtered }, session: { workingDirectory: second } });
        assert.equal((await shown()).reviewId, filtered, "an explicit review for another checkout still opens");
    } finally {
        await canvas.onClose?.({ instanceId });
    }
});

test("reopening a retired commit review without a usable origin keeps its path filters", async () => {
    const repo = path.join(tmp, "proj");
    await runGit(tmp, ["init", "-q", "-b", "main", repo]);
    await mkdir(path.join(repo, "src"));
    await mkdir(path.join(repo, "docs"));
    for (const file of ["src/keep.ts", "src/skip.ts", "docs/guide.md"]) await writeFile(path.join(repo, file), "base\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "base");
    await git(repo, "checkout", "-q", "-b", "feature");
    for (const file of ["src/keep.ts", "src/skip.ts", "docs/guide.md"]) await writeFile(path.join(repo, file), "changed\n");
    await git(repo, "commit", "-q", "-am", "feature work");

    // A historical single-commit review (with the old commit-style ID) that was limited to src/ minus src/skip.ts.
    const store = new Store(defaultDataRoot());
    const service = new ReviewService({ store });
    const filters = { paths: ["src"], exclude: ["src/skip.ts"] };
    const seedId = await service.ensureReview({ repoPath: repo, base: "main", ...filters });
    const seed = required(await store.readReview(seedId));
    const commit = required(seed.git).headCommit;
    const retiredId = `proj-commit-${commit.slice(0, 12)}-0123456789abcdef`;
    await store.updateReview(retiredId, () => ({
        review: { ...seed, reviewId: retiredId, scope: "commit", commit } as Review & { commit: string },
    }));
    await rm(path.dirname(store.reviewFile(seedId)), { recursive: true, force: true });
    const missingOrigin = computeReviewId({ repoRoot: repo, branch: "gone", base: "main" });
    await writeFile(path.join(defaultDataRoot(), "instances.json"), JSON.stringify({
        "no-origin": { reviewId: retiredId, returnReviewId: null },
        "gone-origin": { reviewId: retiredId, returnReviewId: missingOrigin },
    }));

    await loadExtension();
    const canvas = required(host.canvases[0]);
    try {
        for (const instanceId of ["no-origin", "gone-origin"]) {
            await canvas.open({ instanceId, input: {}, session: { workingDirectory: repo } });
            const reopenedId = required(await store.getInstanceContext(instanceId)).reviewId;
            assert.notEqual(reopenedId, retiredId, `${instanceId}: the retired review is not reopened`);
            const reopened = required(await store.readReview(reopenedId));
            assert.notEqual(reopened.scope, "commit");
            assert.deepEqual({ paths: reopened.paths, exclude: reopened.exclude }, filters, `${instanceId}: path filters are preserved`);
            const snapshot = required(await store.readSnapshot(reopenedId, reopened.currentRevisionId));
            assert.deepEqual(snapshot.files.map((f) => f.path), ["src/keep.ts"], `${instanceId}: the fallback review is not widened`);
        }
        assert.ok(host.logs.some(({ message, level }) => level === "warning" && message.includes("historical single-commit review")));
    } finally {
        for (const instanceId of ["no-origin", "gone-origin"]) await canvas.onClose?.({ instanceId });
    }
});
