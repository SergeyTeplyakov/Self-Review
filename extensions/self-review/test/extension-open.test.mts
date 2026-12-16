import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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

const { runGit, Store, defaultDataRoot, ReviewService, AgentReview, computeReviewId, loadExtension } = await import("./modules.mjs");
// Panel close stops the server, but both background recoveries can still create store locks.
const comments = mock.method(ReviewService.prototype, "recoverAbandonedClaims");
const reviews = mock.method(AgentReview.prototype, "recover");
const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args]);

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

after(async () => {
    const results = await Promise.allSettled([...comments.mock.calls, ...reviews.mock.calls].map(call => call.result));
    comments.mock.restore();
    reviews.mock.restore();
    await rm(tmp, { recursive: true, force: true });
    for (const result of results) if (result.status === "rejected") throw result.reason;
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

async function checkout(name: string) {
    const repo = path.join(tmp, name);
    await runGit(tmp, ["init", "-q", "-b", "main", repo]);
    await mkdir(path.join(repo, "src"));
    await writeFile(path.join(repo, "src", "a.ts"), "base\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "base");
    return repo;
}

test("opening without a review or repository shows the session's checkout", async () => {
    const first = await checkout("first-checkout");
    const second = await checkout("second-checkout");
    await loadExtension();
    const canvas = required(host.canvases[0]);
    const store = new Store(defaultDataRoot());
    const instanceId = "shared-panel";
    const shown = async () => {
        const reviewId = required(await store.getInstanceContext(instanceId)).reviewId;
        return { reviewId, repoRoot: await realpath(required(await store.readReview(reviewId)).repoRoot) };
    };
    try {
        await canvas.open({ instanceId, input: { repoPath: first, paths: ["src"], scope: "pending" }, session: { workingDirectory: first } });
        const filtered = (await shown()).reviewId;
        await canvas.open({ instanceId, input: {}, session: { workingDirectory: path.join(first, "src") } });
        assert.equal((await shown()).reviewId, filtered, "reopening from the same checkout keeps its scope and filters");

        await canvas.open({ instanceId, input: {}, session: { workingDirectory: second } });
        assert.equal((await shown()).repoRoot, await realpath(second), "an open panel follows the session's checkout");

        await canvas.onClose?.({ instanceId });
        await canvas.open({ instanceId, input: {}, session: { workingDirectory: first } });
        assert.equal((await shown()).repoRoot, await realpath(first), "a persisted mapping to another checkout is not reused");

        await canvas.open({ instanceId, input: { reviewId: filtered }, session: { workingDirectory: second } });
        assert.equal((await shown()).reviewId, filtered, "an explicit review for another checkout still opens");
    } finally {
        await canvas.onClose?.({ instanceId });
    }
});

test("a non-Git folder may reuse a saved panel, but a failed Git lookup may not", async () => {
    const saved = await checkout("saved-panel");
    const folder = path.join(tmp, "non-git");
    const broken = path.join(tmp, "broken-checkout");
    await mkdir(folder);
    await runGit(tmp, ["init", "-q", "-b", "main", broken]);
    await writeFile(path.join(broken, ".git", "config"), "[broken\n");
    await loadExtension();
    const canvas = required(host.canvases[0]);
    const store = new Store(defaultDataRoot());
    const instanceId = "git-lookup-panel";
    try {
        await canvas.open({ instanceId, input: { repoPath: saved, paths: ["src"], scope: "pending" }, session: { workingDirectory: saved } });
        const mapping = await store.getInstanceContext(instanceId);
        assert.ok(mapping);
        await canvas.open({ instanceId, input: {}, session: { workingDirectory: folder } });
        assert.deepEqual(await store.getInstanceContext(instanceId), mapping);
        await assert.rejects(async () => canvas.open({ instanceId, input: {}, session: { workingDirectory: broken } }), /bad config line/i);
        assert.deepEqual(await store.getInstanceContext(instanceId), mapping);
    } finally {
        await canvas.onClose?.({ instanceId });
    }
});

test("checkout identity respects the filesystem without losing historical reviews", async (t) => {
    const first = await checkout("Project");
    const second = path.join(tmp, "project");
    const store = new Store(defaultDataRoot());
    const service = new ReviewService({ store });
    const all = await service.ensureReview({ repoPath: first });
    if (existsSync(second)) {
        assert.equal(await service.isOtherCheckout(all, second), false, "case aliases of one checkout keep the review");
        assert.equal(await service.ensureReview({ repoPath: second }), all);
        return;
    }
    await checkout("project");
    await t.test("an implicit open drops another checkout's filtered review", async () => {
        await loadExtension();
        const canvas = required(host.canvases[0]);
        const instanceId = "case-distinct-panel";
        try {
            await canvas.open({ instanceId, input: { repoPath: first, paths: ["src"] }, session: { workingDirectory: first } });
            await canvas.open({ instanceId, input: {}, session: { workingDirectory: second } });
            const review = await service.getReview(required(await store.getInstanceContext(instanceId)).reviewId);
            assert.equal(review.repoRoot, second);
            assert.deepEqual(review.paths, []);
        } finally {
            await canvas.onClose?.({ instanceId });
        }
    });
    await t.test("identical comparison settings keep distinct reviews in both scopes", async () => {
        const other = await service.ensureReview({ repoPath: second });
        assert.notEqual(other, all);
        const pending = await service.openSibling(all, "pending");
        // Simulate a sibling link saved before colliding checkout IDs were disambiguated.
        await store.updateReview(other, (review) => ({ review: { ...required(review), siblingReviewId: pending } }));
        const otherPending = await service.openSibling(other, "pending");
        assert.notEqual(otherPending, pending);
        assert.equal((await service.getReview(otherPending)).repoRoot, second);
        assert.equal(await service.openSibling(pending, "all"), all);
        assert.equal(await service.openSibling(otherPending, "all"), other);
        assert.equal(await service.ensureReview({ repoPath: first }), all);
        assert.equal(await service.ensureReview({ repoPath: second }), other);
    });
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
