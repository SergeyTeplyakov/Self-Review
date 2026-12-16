import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    Delivery, ReviewService, SettingsService, Store, computeReviewId, emptyFilters, fileTreeView, normalizeRemoteUrl, pathKey,
    repoIdentity, repoSettings, runGit, scopeOf, selectInstructionMapping, startReviewServer,
} from "./modules.mjs";
import type { Review, ReviewService as ReviewServiceType, ReviewThread } from "../src/lib/review-service.mjs";
import type { Delivery as DeliveryType, SendOptions } from "../src/lib/delivery.mjs";
import type { Store as StoreType } from "../src/lib/store.mjs";
import type { Log, ReviewScope } from "../types/contracts.js";

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "web");
const lines = (n: number, f: (i: number) => string = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n") + "\n";
const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args]);

let tmp: string;
let repo: string;
let seq = 0;

// Fixture: feature is one commit ahead of main, with a staged file, an unstaged edit, and an untracked file on top.
before(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "mr-scope-")));
    repo = path.join(tmp, "proj");
    await runGit(tmp, ["init", "-q", "-b", "main", repo]);
    await writeFile(path.join(repo, "a.cs"), lines(20));
    await writeFile(path.join(repo, "keep.txt"), "unchanged\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "base");
    await git(repo, "checkout", "-q", "-b", "feature");
    await writeFile(path.join(repo, "a.cs"), lines(20, (i) => (i === 5 ? "line 5 COMMITTED" : `line ${i}`)));
    await writeFile(path.join(repo, "committed.txt"), "committed\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "feature work");
    await writeFile(path.join(repo, "a.cs"), lines(20, (i) => (i === 5 ? "line 5 COMMITTED" : i === 15 ? "line 15 PENDING" : `line ${i}`)));
    await writeFile(path.join(repo, "staged.txt"), "staged\n");
    await git(repo, "add", "staged.txt");
    await writeFile(path.join(repo, "untracked.txt"), "untracked\n");
});

after(async () => {
    await rm(tmp, { recursive: true, force: true });
});

// Every test gets its own store so reviews, lessons, and settings never leak between tests.
function fresh(): { store: StoreType; service: ReviewServiceType } {
    const store = new Store(path.join(tmp, `data-${++seq}`));
    const settings = new SettingsService({ store });
    return { store, service: new ReviewService({ store, settings }) };
}

async function waitFor<T>(predicate: () => T | Promise<T>, label: string, timeoutMs = 5000): Promise<Awaited<T>> {
    const start = Date.now();
    for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
        await new Promise((r) => setTimeout(r, 25));
    }
}

interface HttpJson extends Record<string, unknown> {
    review?: { reviewId: string; currentRevisionId: string; scope?: string };
    error?: { code: string; message: string };
    settings?: { repoName: string; autoSaveLearnedRules: boolean; delivery: string; instructionMappings: unknown[]; configured: boolean; dismissed: boolean } | null;
    scope?: string;
    reviewId?: string;
    [key: string]: unknown;
}

interface HttpResponse {
    status: number;
    text: string;
    json: HttpJson | null;
}

function request(
    port: number,
    { method = "GET", pathName, headers = {}, body }: {
        method?: string;
        pathName: string;
        headers?: http.OutgoingHttpHeaders;
        body?: unknown;
    },
): Promise<HttpResponse> {
    return new Promise<HttpResponse>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path: pathName, headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let json: HttpJson | null = null;
                try {
                    const parsed: unknown = JSON.parse(text);
                    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed as HttpJson;
                } catch {}
                if (res.statusCode === undefined) {
                    reject(new Error("HTTP response has no status code."));
                    return;
                }
                resolve({ status: res.statusCode, text, json });
            });
        });
        req.on("error", reject);
        if (body !== undefined) {
            const serialized = typeof body === "string" ? body : JSON.stringify(body);
            if (serialized !== undefined) req.write(serialized);
        }
        req.end();
    });
}

interface ServerContext {
    headers: http.OutgoingHttpHeaders;
    state: () => Promise<HttpJson>;
    post: (pathName: string, body: unknown, extraHeaders?: http.OutgoingHttpHeaders) => Promise<HttpResponse>;
}

async function withServer<T>(
    options: Omit<Parameters<typeof startReviewServer>[0], "webRoot">,
    fn: (context: ServerContext) => Promise<T>,
): Promise<T> {
    const server = await startReviewServer({ ...options, webRoot: WEB_ROOT });
    try {
        const url = new URL(server.url);
        const port = Number(url.port);
        const token = required(url.searchParams.get("t"));
        const headers: http.OutgoingHttpHeaders = { "Content-Type": "application/json", "X-MR-Token": token };
        return await fn({
            headers,
            state: async () => required((await request(port, { pathName: `/api/state?t=${token}` })).json),
            post: (pathName, body, extraHeaders = headers) => request(port, { method: "POST", pathName, headers: extraHeaders, body }),
        });
    } finally {
        await server.close();
    }
}

async function commentThread(service: ReviewServiceType, body = "Prefer early returns") {
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main" });
    const { thread, message } = await service.createThread(reviewId, { kind: "file", path: "a.cs", body, author: "user" });
    return { reviewId, thread, message };
}

const agentReply = (
    service: ReviewServiceType,
    reviewId: string,
    thread: ReviewThread,
    extra: Parameters<ReviewServiceType["addMessage"]>[2],
) => service.addMessage(reviewId, thread.threadId, { author: "agent", body: "Reply", ...extra });

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

function errorHasCode(error: unknown, code: string): boolean {
    return error instanceof Error && "code" in error && error.code === code;
}

test("file history tracks the last completed review and commits even when HEAD advances without a new diff", async () => {
    const { store, service } = fresh();
    const checkout = path.join(tmp, "file-history");
    await git(tmp, "clone", "-q", repo, checkout);
    const reviewId = await service.ensureReview({ repoPath: checkout, base: "origin/main", exclude: ["committed.txt"] });
    const first = await service.fileHistory(reviewId);
    assert.deepEqual(first.commits.map(c => [c.subject, c.paths]), [["feature work", ["a.cs"]]]);
    assert.equal(first.since, null);
    await store.updateReview(reviewId, current => {
        const review = required(current);
        const run = { runId: "one", owner: "test", revisionId: "r1", createdAt: new Date().toISOString(), results: [],
            models: ["test"], intent: "", focus: "review" as const, claimPid: process.pid };
        review.agentReviews = [{ ...run, state: "completed" }, { ...run, runId: "two", revisionId: "r2", state: "failed" }];
        return { review };
    });
    await writeFile(path.join(checkout, "keep.txt"), "changed\n");
    await service.refresh(reviewId);
    const second = await service.fileHistory(reviewId);
    assert.equal(second.since, "r1");
    assert.deepEqual(second.changed, ["keep.txt"]);
    await git(checkout, "commit", "-qam", "second <commit>");
    await service.refresh(reviewId);
    const third = await service.fileHistory(reviewId);
    assert.equal(third.revisionId, second.revisionId);
    assert.deepEqual(third.commits.map(c => [c.subject, c.paths]), [["second <commit>", ["keep.txt"]], ["feature work", ["a.cs"]]]);
    assert.deepEqual(third.changed, ["keep.txt"]);
    assert.deepEqual((await service.fileHistory(await service.openSibling(reviewId, "pending"))).commits, []);
});

test("commit filters follow a branch addition through renames without confusing a reused name", async () => {
    const { service } = fresh();
    const checkout = path.join(tmp, "renamed-history");
    await git(tmp, "clone", "-q", repo, checkout);
    await git(checkout, "mv", "committed.txt", "middle name.txt");
    await git(checkout, "commit", "-qm", "rename once");
    const reviewId = await service.ensureReview({ repoPath: checkout, base: "origin/main", exclude: ["a.cs"] });
    assert.deepEqual((await service.fileHistory(reviewId)).commits.map(c => c.paths), [["middle name.txt"], ["middle name.txt"]]);
    await git(checkout, "mv", "middle name.txt", "final.txt");
    await git(checkout, "commit", "-qm", "rename twice");
    await writeFile(path.join(checkout, "committed.txt"), "unrelated replacement\n");
    await git(checkout, "add", "committed.txt");
    await git(checkout, "commit", "-qm", "reuse original name");
    await service.refresh(reviewId);
    const history = await service.fileHistory(reviewId);
    assert.deepEqual(history.commits.map(c => [c.subject, c.paths]), [
        ["reuse original name", ["committed.txt"]],
        ["rename twice", ["final.txt"]],
        ["rename once", ["final.txt"]],
        ["feature work", ["final.txt"]],
    ]);
});

test("file tree combines initials, glob exclusions, folder, discussion and history without narrowing the snapshot", () => {
    const paths = ["src/CamelCasedThing.ts", "src/nested/CamelCasedThing.test.ts", "test/client.ts", "dist/client.js"];
    const files = paths.map((path, i) => ({ path, status: i ? "added" : "modified" }));
    const counts = new Map([[paths[0], { total: 2, toAddress: 1 }], [paths[1], { total: 1, toAddress: 0 }]]);
    const history = { reviewId: "a", revisionId: "r2", headCommit: "h", since: "r1", changed: paths.slice(1),
        commits: [{ oid: "oid", subject: "Add tests", paths: [paths[2]] }] };
    const filter = (query: string, choice = "", extra = {}) =>
        fileTreeView(files, counts, { ...emptyFilters, query, ...extra }, choice, history).visible.map(f => f.path);
    assert.deepEqual(filter("cct"), paths.slice(0, 2));
    assert.deepEqual(filter("src\\**\\*.TS, !*.test.ts"), [paths[0]]);
    assert.deepEqual(filter("src/*.ts, *.?s", "", { status: "added", discussion: "none" }), paths.slice(2));
    assert.deepEqual(filter("*.ts", "since", { folder: "src/", discussion: "any" }), [paths[1]]);
    assert.deepEqual(filter("*.ts", "oid"), [paths[2]]);
    assert.deepEqual(filter("", "", { discussion: "open" }), [paths[0]]);
    assert.deepEqual(filter("*.cct"), []);
    assert.deepEqual(filter(""), paths);
});

test("each scope diffs against its own base and gets its own review", async () => {
    const { service } = fresh();
    const head = (await runGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
    const mainCommit = (await runGit(repo, ["rev-parse", "main"])).stdout.trim();
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    const pendingId = await service.ensureReview({ repoPath: repo, base: "main", scope: "pending" });
    assert.match(allId, /^proj-feature-vs-main-[0-9a-f]{8}$/);
    assert.match(pendingId, /^proj-feature-pending-[0-9a-f]{8}$/);

    const all = await service.getReview(allId);
    const pending = await service.getReview(pendingId);
    assert.deepEqual([all.scope, pending.scope], ["all", "pending"]);
    assert.deepEqual([all.title, pending.title], ["feature vs main", "feature (pending changes)"]);
    assert.equal(required(all.git).baseCommit, mainCommit);
    assert.deepEqual([required(pending.git).baseCommit, required(pending.git).headCommit], [head, head], "pending compares the working tree with HEAD");
    assert.deepEqual([required(all.git).uncommittedFiles, required(pending.git).uncommittedFiles], [3, 3]);

    const summary = (snapshot: Awaited<ReturnType<ReviewServiceType["getSnapshot"]>>) =>
        snapshot.files.map((file) => [file.path, file.status, file.untracked, file.additions, file.deletions]);
    const allSnapshot = await service.getSnapshot(allId);
    const pendingSnapshot = await service.getSnapshot(pendingId);
    assert.deepEqual(summary(allSnapshot), [
        ["a.cs", "modified", false, 2, 2],
        ["committed.txt", "added", false, 1, 0],
        ["staged.txt", "added", false, 1, 0],
        ["untracked.txt", "added", true, 1, 0],
    ]);
    assert.deepEqual(summary(pendingSnapshot), [
        ["a.cs", "modified", false, 1, 1],
        ["staged.txt", "added", false, 1, 0],
        ["untracked.txt", "added", true, 1, 0],
    ]);
    const rowsOf = (snapshot: Awaited<ReturnType<ReviewServiceType["getSnapshot"]>>) =>
        required(snapshot.files.find((file) => file.path === "a.cs")).hunks.flatMap((hunk) => hunk.rows.map((row) => row.s));
    assert.ok(rowsOf(allSnapshot).includes("line 5 COMMITTED") && rowsOf(allSnapshot).includes("line 15 PENDING"));
    assert.ok(rowsOf(pendingSnapshot).includes("line 15 PENDING"));
    assert.ok(!rowsOf(pendingSnapshot).includes("line 5 COMMITTED"), "committed edits are not pending");
});

test("review ids stay stable for the all scope and differ per scope, branch, base, and pathspec", () => {
    const input = { repoRoot: path.join(os.tmpdir(), "Proj"), branch: "feature", base: "main" };
    const preScopeHash = createHash("sha256")
        .update([path.resolve(input.repoRoot).toLowerCase(), "feature", "main", "", ""].join("|"))
        .digest("hex")
        .slice(0, 8);
    assert.equal(computeReviewId(input), `proj-feature-vs-main-${preScopeHash}`, "existing reviews keep their ids and threads");
    assert.equal(computeReviewId({ ...input, scope: "all" }), computeReviewId(input));
    const pending = computeReviewId({ ...input, scope: "pending" });
    assert.match(pending, /^proj-feature-pending-[0-9a-f]{8}$/);
    const ids = new Set([
        computeReviewId(input),
        pending,
        computeReviewId({ ...input, branch: "other" }),
        computeReviewId({ ...input, base: "develop" }),
        computeReviewId({ ...input, paths: ["src"] }),
        computeReviewId({ ...input, exclude: ["docs"] }),
        computeReviewId({ ...input, scope: "pending", branch: "other" }),
    ]);
    assert.equal(ids.size, 7);
    assert.equal(computeReviewId({ ...input, paths: ["b", "a"] }), computeReviewId({ ...input, paths: ["a", "b"] }), "pathspec order does not matter");
});

test("review ids stay distinct per scope when a long branch name truncates the readable prefix", () => {
    const branch = `dev/someone/${"a-long-description-".repeat(6)}`;
    const input = { repoRoot: path.join(os.tmpdir(), "Proj"), branch, base: "main" };
    assert.notEqual(computeReviewId(input), computeReviewId({ ...input, scope: "pending" }));
});

test("openSibling moves between the two scopes of a branch, and each scope keeps its own threads", async () => {
    const { service } = fresh();
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    assert.equal(await service.openSibling(allId, "all"), allId, "the current scope is a no-op");
    const pendingId = await service.openSibling(allId, "pending");
    assert.match(pendingId, /^proj-feature-pending-/);
    assert.equal(await service.openSibling(pendingId, "pending"), pendingId);
    assert.equal(await service.openSibling(pendingId, "all"), allId, "toggling back returns to the original review");
    assert.equal(await service.ensureReview({ repoPath: repo, base: "main", scope: "pending" }), pendingId, "opening by scope finds the same sibling");

    const all = await service.getReview(allId);
    const sibling = await service.getReview(pendingId);
    assert.deepEqual(
        [sibling.scope, sibling.base, sibling.repoRoot, sibling.originBranch, sibling.currentRevisionId],
        ["pending", "main", all.repoRoot, "feature", "r1"],
        "the sibling is captured as soon as it is opened",
    );

    await service.createThread(allId, { kind: "file", path: "committed.txt", body: "Only in the full review", author: "user" });
    await service.createThread(pendingId, { kind: "line", path: "a.cs", side: "new", startLine: 15, body: "Only in the pending review", author: "user" });
    assert.deepEqual((await service.getReview(allId)).threads.map((t) => t.messages[0].body), ["Only in the full review"]);
    assert.deepEqual((await service.getReview(pendingId)).threads.map((t) => t.messages[0].body), ["Only in the pending review"]);
});

test("the sibling review inherits the pathspecs, and its title follows the scope", async () => {
    const { service } = fresh();
    const filtered = await service.ensureReview({ repoPath: repo, base: "main", exclude: ["keep.txt"], paths: ["a.cs", "committed.txt"] });
    const filteredPending = await service.getReview(await service.openSibling(filtered, "pending"));
    assert.equal(filteredPending.title, "feature (pending changes)", "a default title is regenerated for the new scope");
    assert.deepEqual([filteredPending.paths, filteredPending.exclude], [["a.cs", "committed.txt"], ["keep.txt"]]);
    assert.deepEqual((await service.getSnapshot(filteredPending.reviewId)).files.map((f) => f.path), ["a.cs"], "the pathspec still filters the pending diff");

    const custom = await service.ensureReview({ repoPath: repo, base: "main", exclude: ["staged.txt"], title: "Release prep" });
    const customPending = await service.openSibling(custom, "pending");
    assert.equal((await service.getReview(customPending)).title, "Release prep (pending changes)");

    const pendingFirst = await service.ensureReview({ repoPath: repo, base: "main", exclude: ["untracked.txt"], scope: "pending", title: "Release prep (pending changes)" });
    const customAll = await service.openSibling(pendingFirst, "all");
    assert.equal((await service.getReview(customAll)).title, "Release prep", "the pending suffix is dropped when going back to all");
});

test("ensureReview with a reviewId switches scope instead of refreshing when the scope differs", async () => {
    const { service } = fresh();
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    assert.equal(await service.ensureReview({ reviewId: allId }), allId, "no scope keeps the review");
    assert.equal(await service.ensureReview({ reviewId: allId, scope: "all" }), allId, "the same scope keeps the review");
    const pendingId = await service.ensureReview({ reviewId: allId, scope: "pending" });
    assert.notEqual(pendingId, allId);
    assert.equal(scopeOf(await service.getReview(pendingId)), "pending");
    assert.equal(await service.ensureReview({ reviewId: pendingId, scope: "all" }), allId);
    assert.equal(await service.ensureReview({ reviewId: pendingId }), pendingId);
});

test("an invalid scope is rejected wherever it can be supplied", async () => {
    const { service } = fresh();
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    const invalid = (fn: () => Promise<unknown>) => assert.rejects(fn, (error) =>
        error instanceof Error && "code" in error && error.code === "invalid_input");
    await invalid(() => service.ensureReview({ repoPath: repo, base: "main", scope: "everything" }));
    await invalid(() => service.ensureReview({ repoPath: repo, base: "main", scope: "" }));
    await invalid(() => service.ensureReview({ reviewId: allId, scope: "everything" }));
    await invalid(() => service.openSibling(allId, "everything" as unknown as ReviewScope));
    await invalid(() => service.openSibling(allId, "" as unknown as ReviewScope));
});

test("a review saved before scopes existed behaves as an all-scope review", async () => {
    const { store, service } = fresh();
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    await store.updateReview(allId, (current) => {
        const r = required(current);
        delete r.scope;
        delete r.originBranch;
        return { review: r };
    });
    const legacy = await service.getReview(allId);
    assert.equal("scope" in legacy, false);
    assert.equal(scopeOf(legacy), "all");
    assert.equal(service.summarize(legacy).scope, "all");
    assert.equal(await service.ensureReview({ reviewId: allId }), allId);
    assert.equal(await service.ensureReview({ reviewId: allId, scope: "all" }), allId, "an explicit all scope is not a switch");

    const pendingId = await service.openSibling(allId, "pending");
    assert.match(pendingId, /^proj-feature-pending-/);
    assert.equal(await service.openSibling(pendingId, "all"), allId, "the sibling of a pending review resolves back to the legacy id");
});

test("committing pending work empties the pending review while the all review keeps the change", async () => {
    const work = path.join(tmp, "flow");
    await runGit(tmp, ["init", "-q", "-b", "main", work]);
    await writeFile(path.join(work, "a.cs"), lines(10));
    await git(work, "add", ".");
    await git(work, "commit", "-q", "-m", "base");
    await git(work, "checkout", "-q", "-b", "feature");
    await writeFile(path.join(work, "a.cs"), lines(10, (i) => (i === 4 ? "line 4 EDITED" : `line ${i}`)));

    const { service } = fresh();
    const pendingId = await service.ensureReview({ repoPath: work, base: "main", scope: "pending" });
    const allId = await service.openSibling(pendingId, "all");
    const fileCount = async (id: string) => (await service.getSnapshot(id)).files.length;
    assert.deepEqual([await fileCount(pendingId), await fileCount(allId)], [1, 1]);

    await git(work, "commit", "-q", "-am", "work");
    assert.equal((await service.refresh(pendingId)).created, true);
    assert.equal((await service.refresh(allId)).created, false, "committing does not change the diff against the merge-base");
    assert.deepEqual([await fileCount(pendingId), await fileCount(allId)], [0, 1]);
    const pending = await service.getReview(pendingId);
    assert.equal(required(pending.git).uncommittedFiles, 0);
    assert.equal(required(pending.git).baseCommit, required(pending.git).headCommit);
});

test("a proposed guideline is saved by Self-Review or declined by the agent", async (t) => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    const rule = "Prefer early returns over nested conditionals.";
    const mapping = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true };
    await settings.update(repo, { instructionMappings: [mapping] });
    t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));

    const proposal = await agentReply(service, reviewId, thread, { inReplyTo: message.messageId, lessons: [{ rule, status: "proposed" }] });
    const [lesson] = (await service.getReview(reviewId)).lessons;
    assert.match(lesson.lessonId, /^l-[0-9a-f]{8}$/);
    assert.deepEqual([lesson.status, lesson.scope, lesson.savedTo, lesson.rule], ["proposed", "repo", null, rule], "a proposal is not saved anywhere yet");
    assert.deepEqual(proposal.message.lessonIds, [lesson.lessonId]);

    const saved = await service.saveLesson(reviewId, lesson.lessonId, {
        rule, scope: "repo", mapping,
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    });
    const settled = (await service.getReview(reviewId)).lessons;
    assert.equal(settled.length, 1, "the proposal is updated, not duplicated");
    assert.deepEqual([saved.status, saved.savedTo, settled[0].status, settled[0].savedTo, settled[0].rule],
        ["saved", ".github/instructions/csharp.instructions.md", "saved", ".github/instructions/csharp.instructions.md", rule]);
    assert.match(await readFile(path.join(repo, ".github", "instructions", "csharp.instructions.md"), "utf8"), /applyTo: "\*\*\/\*\.cs"/);
    assert.match(await readFile(path.join(repo, ".github", "instructions", "csharp.instructions.md"), "utf8"), /- Prefer early returns over nested conditionals\./);
    assert.ok(settled[0].updatedAt);

    await agentReply(service, reviewId, thread, { lessons: [{ rule: "Log the correlation id.", status: "proposed" }] });
    await agentReply(service, reviewId, thread, { lessons: [{ rule: "  log the CORRELATION   id ", status: "declined" }] });
    const lessons = (await service.getReview(reviewId)).lessons;
    assert.equal(lessons.length, 2, "repeating a proposed rule settles it instead of adding another");
    assert.deepEqual([lessons[1].status, lessons[1].savedTo], ["declined", null]);
    assert.deepEqual(service.summarize(await service.getReview(reviewId)).lessons.map((l) => l.status), ["saved", "declined"]);

    const log = (await readFile(path.join(store.root, "lessons.jsonl"), "utf8")).trim().split("\n");
    assert.equal(log.length, 4, "every change is appended");
    assert.deepEqual(
        (await store.readLessons()).map((l) => [l.lessonId, l.status]),
        lessons.map((l) => [l.lessonId, l.status]),
        "the latest record of each lesson wins",
    );
});

test("legacy repository proposals recover their reviewed path from the thread before saving", async (t) => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    await settings.update(repo, { instructionMappings: [{ pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true }] });
    t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));

    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    await store.updateReview(reviewId, (current) => {
        const review = required(current);
        delete review.lessons[0].reviewedPath;
        delete review.lessons[0].destination;
        return { review };
    });

    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));
    assert.deepEqual(
        await service.previewLessonDestination(reviewId, lesson.lessonId, {
            mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
        }),
        { savedTo: ".github/instructions/csharp.instructions.md", needsConfirmation: true },
    );
    const saved = await service.saveLesson(reviewId, lesson.lessonId, { rule: lesson.rule, scope: "repo" });
    assert.deepEqual([saved.status, saved.reviewedPath, saved.savedTo], ["saved", "a.cs", ".github/instructions/csharp.instructions.md"]);
    assert.match(await readFile(path.join(repo, ".github", "instructions", "csharp.instructions.md"), "utf8"), /- Keep error paths explicit\./);
});

test("concurrent instruction-mapping updates preserve additions from different reviews", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const first = { pathPrefix: "src/First", instructionRoot: "src/First", splitLanguageSpecific: true };
    const second = { pathPrefix: "src/Second", instructionRoot: "src/Second", splitLanguageSpecific: false };

    await Promise.all([
        settings.updateInstructionMappings(repo, (mappings) => [...mappings, first]),
        settings.updateInstructionMappings(repo, (mappings) => [...mappings, second]),
    ]);

    assert.deepEqual(
        (await settings.get(repo)).instructionMappings.sort((a, b) => a.pathPrefix.localeCompare(b.pathPrefix)),
        [first, second],
    );
});

test("auto-save holds the settings lock until its mapped write is complete", async (t) => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const service = new ReviewService({ store, settings, autoSaveLearnedRules: async (root) => (await settings.get(root)).autoSaveLearnedRules });
    const otherSettings = new SettingsService({ store: new Store(store.root) });
    const mapping = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: false };
    await settings.update(repo, { autoSaveLearnedRules: true, instructionMappings: [mapping] });
    const { reviewId, thread, message } = await commentThread(service);
    const file = path.join(repo, ".github", "copilot-instructions.md");
    t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const originalLock = store.lock.bind(store);
    store.lock = async <T,>(key: string, action: () => Promise<T>): Promise<T> => {
        if (key.startsWith("guideline-root:")) { entered(); await released; }
        return originalLock(key, action);
    };
    const save = agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed", destination: { kind: "general" } }],
    });
    await Promise.race([waiting, save.then(() => { throw new Error("Auto-save did not reach the instruction-root lock."); })]);
    try {
        const settingsLock = path.join(store.root, "locks", `${createHash("sha256").update("settings").digest("hex")}.lock`);
        await access(settingsLock);
        const remove = otherSettings.update(repo, { instructionMappings: [] });
        release();
        await Promise.all([save, remove]);
        assert.match(await readFile(file, "utf8"), /Keep error paths explicit\./);
        assert.deepEqual((await settings.get(repo)).instructionMappings, []);
        const lesson = required((await service.getReview(reviewId)).lessons[0]);
        assert.deepEqual([lesson.status, lesson.savedTo], ["saved", ".github/copilot-instructions.md"]);
    } finally {
        release();
        await save;
    }
});

test("auto-save uses the current mapping when removal wins the settings lock", async (t) => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const otherSettings = new SettingsService({ store: new Store(store.root) });
    const service = new ReviewService({ store, settings, autoSaveLearnedRules: async (root) => (await settings.get(root)).autoSaveLearnedRules });
    await settings.update(repo, {
        autoSaveLearnedRules: true,
        instructionMappings: [{ pathPrefix: "", instructionRoot: "", splitLanguageSpecific: false }],
    });
    const { reviewId, thread, message } = await commentThread(service);
    const file = path.join(repo, ".github", "copilot-instructions.md");
    t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const originalLock = store.lock.bind(store);
    store.lock = async <T,>(key: string, action: () => Promise<T>): Promise<T> => {
        if (key === "settings") { entered(); await released; }
        return originalLock(key, action);
    };
    const save = agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed", destination: { kind: "general" } }],
    });
    await Promise.race([waiting, save.then(() => { throw new Error("Auto-save did not reach the settings lock."); })]);
    try {
        await otherSettings.update(repo, { instructionMappings: [] });
    } finally {
        release();
        await save;
    }
    await assert.rejects(readFile(file), { code: "ENOENT" });
    const lesson = required((await service.getReview(reviewId)).lessons[0]);
    assert.equal(lesson.status, "proposed");
    assert.match(lesson.saveError ?? "", /Choose an instruction destination/);
});

test("case-equivalent mapping confirmation replaces the existing entry on case-insensitive hosts",
    { skip: process.platform !== "win32" && process.platform !== "darwin" }, async (t) => {
        const { store, service } = fresh();
        const settings = new SettingsService({ store });
        const old = { pathPrefix: "a.cs", instructionRoot: "", splitLanguageSpecific: false };
        const selected = { pathPrefix: "A.CS", instructionRoot: "", splitLanguageSpecific: false };
        await settings.update(repo, { instructionMappings: [old] });
        await assert.rejects(settings.update(repo, { instructionMappings: [old, selected] }),
            (error) => errorHasCode(error, "invalid_input"));
        await assert.rejects(settings.updateInstructionMappings(repo, (mappings) => [...mappings, selected]),
            (error) => errorHasCode(error, "invalid_input"));
        const { reviewId, thread, message } = await commentThread(service);
        await agentReply(service, reviewId, thread, {
            inReplyTo: message.messageId, lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
        });
        const lesson = required((await service.getReview(reviewId)).lessons[0]);
        t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));
        const saved = await service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo", mapping: selected, destination: { kind: "general" },
        });
        assert.equal(saved.status, "saved");
        assert.deepEqual((await settings.get(repo)).instructionMappings, [selected]);
    });

test("case-alias conflicts are rejected before saving a guideline on case-insensitive hosts",
    { skip: process.platform !== "win32" && process.platform !== "darwin" }, async (t) => {
        const { store, service } = fresh();
        const settings = new SettingsService({ store });
        const original = { pathPrefix: "a.cs", instructionRoot: "", splitLanguageSpecific: false };
        const changed = { ...original, instructionRoot: "other" };
        const selected = { ...original, pathPrefix: "A.CS" };
        const { reviewId, thread, message } = await commentThread(service);
        await agentReply(service, reviewId, thread, {
            inReplyTo: message.messageId, lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
        });
        const lesson = required((await service.getReview(reviewId)).lessons[0]);
        const general = path.join(repo, ".github", "copilot-instructions.md");
        t.after(() => rm(path.join(repo, ".github"), { recursive: true, force: true }));
        await settings.update(repo, { instructionMappings: [changed] });
        await assert.rejects(service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo", mapping: selected, destination: { kind: "general" },
            expectedInstructionMappings: [original],
        }), (error) => errorHasCode(error, "conflict"));
        await assert.rejects(readFile(general), { code: "ENOENT" });

        const { key } = await repoIdentity(repo);
        const aliases = [
            { pathPrefix: "other", instructionRoot: "", splitLanguageSpecific: false },
            { pathPrefix: "OTHER", instructionRoot: "", splitLanguageSpecific: false },
        ];
        await store.updateSettings((document) => {
            document.repos[key].instructionMappings = aliases;
        });
        await assert.rejects(service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo", mapping: selected, destination: { kind: "general" },
        }), (error) => errorHasCode(error, "invalid_input"));
        await assert.rejects(readFile(general), { code: "ENOENT" });
        assert.deepEqual((await settings.get(repo)).instructionMappings, aliases);
    });

test("instruction-mapping updates reject a merged list over the settings limit without persisting it", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const mappings = Array.from({ length: 100 }, (_, index) => ({
        pathPrefix: `src/Area${index}`, instructionRoot: `src/Area${index}`, splitLanguageSpecific: true,
    }));
    await settings.update(repo, { instructionMappings: mappings });

    await assert.rejects(
        settings.updateInstructionMappings(repo, (current) => [...current, {
            pathPrefix: "src/Overflow", instructionRoot: "src/Overflow", splitLanguageSpecific: true,
        }]),
        (error) => errorHasCode(error, "invalid_input"),
    );
    assert.equal((await settings.get(repo)).instructionMappings.length, 100);
});

test("editing mappings rejects a stale Configure snapshot instead of erasing a concurrent addition", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const original = { pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: true };
    const concurrent = { pathPrefix: "src/Other", instructionRoot: "src/Other", splitLanguageSpecific: false };
    const edited = { pathPrefix: "src/Area", instructionRoot: "docs/Area", splitLanguageSpecific: true };
    await settings.update(repo, { instructionMappings: [original] });
    await settings.update(repo, { instructionMappings: [original, concurrent] });

    await assert.rejects(
        settings.update(repo, {
            instructionMappings: [edited],
            expectedInstructionMappings: [original],
        }),
        (error) => errorHasCode(error, "conflict"),
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, [original, concurrent]);
});

test("saving rejects a confirmed mapping shadowed by a more-specific entry", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    const specific = { pathPrefix: "a.cs", instructionRoot: "src/Specific", splitLanguageSpecific: true };
    await settings.update(repo, { instructionMappings: [specific] });
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));

    await assert.rejects(
        service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo",
            mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
            destination: { kind: "general" },
        }),
        /shadowed by a more-specific mapping/,
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, [specific]);
    await assert.rejects(access(path.join(repo, ".github", "copilot-instructions.md")), { code: "ENOENT" });
});

test("saving rejects a confirmed mapping over the limit before writing the guideline", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const mappings = Array.from({ length: 100 }, (_, index) => ({
        pathPrefix: `other/${index}`,
        instructionRoot: `other/${index}`,
        splitLanguageSpecific: true,
    }));
    await settings.update(repo, { instructionMappings: mappings });
    const { reviewId, thread, message } = await commentThread(service);
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));

    await assert.rejects(
        service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo",
            mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
            destination: { kind: "general" },
        }),
        (error) => errorHasCode(error, "invalid_input"),
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, mappings);
    assert.equal(required((await service.getReview(reviewId)).lessons[0]).status, "proposed");
    await assert.rejects(access(path.join(repo, ".github", "copilot-instructions.md")), { code: "ENOENT" });
});

test("saving rejects a confirmed mapping when the stored mapping changed after the card was shown", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    const shown = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true };
    const concurrent = { pathPrefix: "", instructionRoot: "docs", splitLanguageSpecific: false };
    const confirmed = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: false };
    await settings.update(repo, { instructionMappings: [shown] });
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));
    await settings.update(repo, { instructionMappings: [concurrent] });

    await assert.rejects(
        service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo", mapping: confirmed,
            destination: { kind: "general" },
            expectedInstructionMappings: [shown],
        }),
        (error) => errorHasCode(error, "conflict") && /mappings changed after this guideline was shown/.test((error as Error).message),
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, [concurrent]);
    assert.equal(required((await service.getReview(reviewId)).lessons[0]).status, "proposed");
    await assert.rejects(access(path.join(repo, ".github", "copilot-instructions.md")), { code: "ENOENT" });
    await assert.rejects(access(path.join(repo, "docs", ".github", "copilot-instructions.md")), { code: "ENOENT" });
});

test("a rejected confirmed save does not remember its mapping", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));

    await assert.rejects(
        service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo",
            mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
            destination: { kind: "general" },
            expectedSavedTo: ".github/instructions/csharp.instructions.md",
            expectedInstructionMappings: [],
        }),
        /destination changed/,
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, [], "the mapping is persisted only with a successful save");
    await assert.rejects(access(path.join(repo, ".github", "copilot-instructions.md")), { code: "ENOENT" });
});

test("a confirmed mapping beyond the mapping limit is rejected before the rule is written", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const { reviewId, thread, message } = await commentThread(service);
    const existing = Array.from({ length: 100 }, (_, index) => ({
        pathPrefix: `area${index}`, instructionRoot: `area${index}`, splitLanguageSpecific: true,
    }));
    await settings.update(repo, { instructionMappings: existing });
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Keep error paths explicit.", status: "proposed" }],
    });
    const lesson = await service.getReview(reviewId).then((review) => required(review.lessons[0]));

    await assert.rejects(
        service.saveLesson(reviewId, lesson.lessonId, {
            rule: lesson.rule, scope: "repo",
            mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
            destination: { kind: "general" },
            expectedInstructionMappings: existing,
        }),
        (error) => errorHasCode(error, "invalid_input") && /at most 100 mappings/.test((error as Error).message),
    );
    assert.deepEqual((await settings.get(repo)).instructionMappings, existing);
    assert.equal(required((await service.getReview(reviewId)).lessons[0]).status, "proposed");
    await assert.rejects(access(path.join(repo, ".github", "copilot-instructions.md")), { code: "ENOENT" });
});

test("legacy lessons without a status still read as saved", async () => {
    const { store, service } = fresh();
    const { reviewId, thread, message } = await commentThread(service);
    await agentReply(service, reviewId, thread, {
        inReplyTo: message.messageId,
        lessons: [{ rule: "Explain renames", scope: "repo", status: "proposed" }],
    });
    await store.updateReview(reviewId, (current) => {
        const r = required(current);
        delete r.lessons[0].status;
        r.lessons[0].savedTo = ".github/copilot-instructions.md";
        return { review: r };
    });
    const legacy = await service.getReview(reviewId);
    assert.equal("status" in legacy.lessons[0], false);
    assert.equal(legacy.lessons[0].savedTo, ".github/copilot-instructions.md");
    assert.equal(service.summarize(legacy).lessons[0].status, "saved");
});

test("lesson updates are validated before anything is written", async () => {
    const { store, service } = fresh();
    const { reviewId, thread } = await commentThread(service);
    const other = await service.createThread(reviewId, { kind: "file", path: "keep.txt", body: "Another thread", author: "user" });
    await agentReply(service, reviewId, thread, { lessons: [{ rule: "Keep methods short.", status: "proposed" }] });
    const lesson = required((await service.getReview(reviewId)).lessons[0]);
    const snapshot = JSON.stringify(await service.getReview(reviewId));

    const rejects = (target: ReviewThread, lessons: unknown[], code: string) =>
        assert.rejects(
            () => agentReply(service, reviewId, target, { lessons }),
            (error) => error instanceof Error && "code" in error && error.code === code,
            JSON.stringify(lessons),
        );
    await rejects(thread, [{ rule: "Valid rule", status: "maybe" }], "invalid_input");
    await rejects(thread, [{ rule: "Valid rule", scope: "team" }], "invalid_input");
    await rejects(thread, [{ rule: "   " }], "invalid_input");
    await rejects(thread, [{}], "invalid_input");
    await rejects(thread, [null], "invalid_input");
    await rejects(thread, [{ lessonId: "l-00000000", status: "proposed" }], "not_found");
    await rejects(other.thread, [{ lessonId: lesson.lessonId, status: "proposed" }], "not_found");
    await rejects(thread, [{ rule: "Valid rule", status: "saved" }], "invalid_input");
    await rejects(thread, [{ rule: "Valid rule", savedTo: ".github/copilot-instructions.md" }], "invalid_input");
    assert.equal(JSON.stringify(await service.getReview(reviewId)), snapshot, "a rejected reply leaves the review untouched");
    assert.equal((await store.readLessons()).length, 1);
});

test("normalizeRemoteUrl reduces equivalent remote spellings to host/owner/repo", () => {
    for (const url of [
        "https://github.com/Owner/Repo.git",
        "https://user:pw@GitHub.com:443/Owner/Repo.git/",
        "git@github.com:Owner/Repo.git",
        "ssh://git@github.com:22/Owner/Repo.git",
        "github.com/owner/repo",
        "  https://github.com/owner/repo  ",
    ]) {
        assert.equal(normalizeRemoteUrl(url), "github.com/owner/repo", url);
    }
    assert.equal(normalizeRemoteUrl("https://contoso@dev.azure.com/contoso/Project/_git/Repo"), "dev.azure.com/contoso/project/_git/repo");
    assert.notEqual(normalizeRemoteUrl("https://gitlab.com/owner/repo"), "github.com/owner/repo");
    assert.notEqual(normalizeRemoteUrl("https://github.com/owner/other"), "github.com/owner/repo");
});

test("normalizeRemoteUrl keeps a non-default port, which can name a different server", () => {
    assert.equal(normalizeRemoteUrl("ssh://git@host.example:2222/o/r.git"), "host.example:2222/o/r");
    assert.equal(normalizeRemoteUrl("https://host.example:8443/o/r"), "host.example:8443/o/r");
    assert.notEqual(normalizeRemoteUrl("https://host.example:8443/o/r"), normalizeRemoteUrl("https://host.example/o/r"));
    assert.equal(normalizeRemoteUrl("https://host.example:22/o/r"), "host.example:22/o/r", "a default port only counts for its own scheme");
    assert.equal(normalizeRemoteUrl("http://host.example:80/o/r"), "host.example/o/r");
    assert.equal(normalizeRemoteUrl("git://host.example:9418/o/r"), "host.example/o/r");
});

test("normalizeRemoteUrl folds path case only on hosts that ignore it", () => {
    assert.notEqual(normalizeRemoteUrl("ssh://git@host.example/srv/Repo.git"), normalizeRemoteUrl("ssh://git@host.example/srv/repo.git"),
        "a self-hosted server can have two repositories that differ only in case");
    assert.equal(normalizeRemoteUrl("https://HOST.Example:8443/srv/Repo"), "host.example:8443/srv/Repo", "the host is always folded");
    assert.equal(normalizeRemoteUrl("git@GitHub.com:Owner/Repo.git"), "github.com/owner/repo");
    assert.equal(normalizeRemoteUrl("https://contoso.ghe.com/Owner/Repo"), "contoso.ghe.com/owner/repo");
    assert.equal(normalizeRemoteUrl("https://Contoso.VisualStudio.com/Project/_git/Repo"), "contoso.visualstudio.com/project/_git/repo");
    assert.equal(normalizeRemoteUrl("git@ssh.dev.azure.com:v3/Contoso/Project/Repo"), "ssh.dev.azure.com/v3/contoso/project/repo");
    assert.equal(normalizeRemoteUrl("https://notgithub.com/Owner/Repo"), "notgithub.com/Owner/Repo");
});

test("pathKey folds case only where the file system usually does", () => {
    assert.equal(pathKey("/Work/Repo", "linux"), "/Work/Repo");
    assert.equal(pathKey("C:\\Work\\Repo", "win32"), "c:\\work\\repo");
    assert.equal(pathKey("/Work/Repo", "darwin"), "/work/repo");
});

test("repoIdentity resolves a local-path origin against its repository", async () => {
    const init = async (dir: string) => {
        await mkdir(dir, { recursive: true });
        await runGit(tmp, ["init", "-q", "-b", "main", dir]);
        return dir;
    };
    const first = await init(path.join(tmp, "rel-a", "repo"));
    const second = await init(path.join(tmp, "rel-b", "repo"));
    for (const r of [first, second]) await git(r, "remote", "add", "origin", "../upstream.git");
    const a = await repoIdentity(first);
    assert.notEqual(a.key, (await repoIdentity(second)).key, "the same relative origin names different repositories");
    assert.equal(a.name, "upstream");

    const upstream = path.join(tmp, "rel-a", "upstream.git");
    const byPath = await init(path.join(tmp, "rel-c"));
    await git(byPath, "remote", "add", "origin", upstream);
    assert.equal((await repoIdentity(byPath)).key, a.key, "an absolute path names the same repository");
    const byUrl = await init(path.join(tmp, "rel-d"));
    await git(byUrl, "remote", "add", "origin", pathToFileURL(upstream).href);
    assert.equal((await repoIdentity(byUrl)).key, a.key, "a file URL names the same repository");
});

test("repoIdentity follows the origin remote across clones and worktrees, and falls back to checkout names", async () => {
    const main = path.join(tmp, "ident");
    await runGit(tmp, ["init", "-q", "-b", "main", main]);
    await writeFile(path.join(main, "f.txt"), "x\n");
    await git(main, "add", ".");
    await git(main, "commit", "-q", "-m", "init");
    const worktree = path.join(tmp, "ident-wt");
    await git(main, "worktree", "add", "-q", "-b", "other", worktree);

    const local = await repoIdentity(main);
    assert.match(local.key, /^local:/);
    assert.equal(local.name, "ident");
    const localWorktree = await repoIdentity(worktree);
    assert.equal(localWorktree.key, local.key, "local-only worktrees share the repository key");
    assert.equal(localWorktree.name, "ident-wt", "without a configured main checkout, a linked worktree uses its checkout name");

    await git(main, "remote", "add", "origin", "git@github.com:Owner/My-Repo.git");
    assert.deepEqual(await repoIdentity(main), { key: "remote:github.com/owner/my-repo", name: "My-Repo" });
    assert.deepEqual(await repoIdentity(worktree), { key: "remote:github.com/owner/my-repo", name: "My-Repo" });

    const clone = path.join(tmp, "ident-clone");
    await runGit(tmp, ["init", "-q", "-b", "main", clone]);
    await git(clone, "remote", "add", "origin", "https://user@github.com/owner/my-repo.git");
    assert.equal((await repoIdentity(clone)).key, "remote:github.com/owner/my-repo", "a clone over another protocol is the same repository");
});

test("local repository settings survive a junction alias and preserve existing entries", async () => {
    const actual = path.join(tmp, "identity-real");
    const alias = path.join(tmp, "identity-alias");
    const other = path.join(tmp, "identity-other");
    await runGit(tmp, ["init", "-q", "-b", "main", actual]);
    await runGit(tmp, ["init", "-q", "-b", "main", other]);
    await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");
    const { store } = fresh();
    const aliasGitDir = path.join(alias, ".git");
    const legacyKey = `local:${process.platform === "win32" || process.platform === "darwin" ? aliasGitDir.toLowerCase() : aliasGitDir}`;
    const mapping = { pathPrefix: "src", instructionRoot: "src", splitLanguageSpecific: true };
    await store.updateSettings((document) => {
        document.repos[legacyKey] = { autoSaveLearnedRules: true, instructionMappings: [mapping] };
    });

    const reopened = new SettingsService({ store: new Store(store.root) });
    assert.deepEqual((await reopened.get(actual)).instructionMappings, [mapping]);
    assert.equal((await reopened.get(actual)).autoSaveLearnedRules, true);
    assert.deepEqual((await reopened.get(other)).instructionMappings, []);
    const physicalGitDir = path.join(await realpath(actual), ".git");
    const canonicalKey = process.platform === "darwin" ? `local-real:${physicalGitDir}` : `local:${pathKey(physicalGitDir)}`;
    await reopened.update(actual, { delivery: "batch" });
    assert.equal((await reopened.get(alias)).delivery, "batch");
    await reopened.updateInstructionMappings(alias, (mappings) => [...mappings, { pathPrefix: "docs", instructionRoot: "", splitLanguageSpecific: false }]);
    assert.equal((await reopened.get(actual)).instructionMappings.length, 2);
    assert.deepEqual(Object.keys((await store.readSettings()).repos), [canonicalKey]);
    await rm(alias);
    const restarted = new SettingsService({ store: new Store(store.root) });
    assert.equal((await restarted.get(actual)).instructionMappings.length, 2);
    assert.equal((await restarted.get(actual)).autoSaveLearnedRules, true);
    await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir");

    const invalidKey = "local:\0unresolvable";
    await store.updateSettings((document) => { document.repos[invalidKey] = { delivery: "immediate" }; });
    const warnings: string[] = [];
    const withLog = new SettingsService({ store, log: (message) => warnings.push(message) });
    assert.equal((await withLog.get(actual)).delivery, "batch");
    await withLog.update(actual, { delivery: "ask" });
    assert.ok(warnings.some((message) => message.includes("Could not resolve a stored repository settings path")));
    assert.equal((await store.readSettings()).repos[invalidKey].delivery, "immediate");

    await store.updateSettings((document) => { document.repos[legacyKey] = { delivery: "immediate" }; });
    await assert.rejects(reopened.get(actual), /Multiple settings entries/);
    await assert.rejects(reopened.update(alias, { delivery: "ask" }), /Multiple settings entries/);
    assert.equal((await store.readSettings()).repos[legacyKey].delivery, "immediate");
});

test("local settings resolve the physical path before applying macOS identity case folding", async (t) => {
    const mixedCaseRepo = path.join(tmp, "UpperCaseRepository");
    const alias = path.join(tmp, "UpperCaseAlias");
    await runGit(tmp, ["init", "-q", "-b", "main", mixedCaseRepo]);
    await symlink(mixedCaseRepo, alias, process.platform === "win32" ? "junction" : "dir");
    const { store } = fresh();
    const legacyKey = `local:${path.join(alias, ".git").toLowerCase()}`;
    const mapping = { pathPrefix: "src", instructionRoot: "src", splitLanguageSpecific: true };
    await store.updateSettings((document) => {
        document.repos[legacyKey] = { autoSaveLearnedRules: true, instructionMappings: [mapping] };
    });
    const settings = new SettingsService({ store });
    const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
    assert.ok(descriptor);
    const realpathSpy = t.mock.method(fs.promises, "realpath");
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", { ...descriptor, value: "darwin" });
    try {
        assert.deepEqual((await settings.get(mixedCaseRepo)).instructionMappings, [mapping]);
        await settings.update(mixedCaseRepo, { delivery: "batch" });
        const reopened = new SettingsService({ store: new Store(store.root) });
        assert.equal((await reopened.get(mixedCaseRepo)).autoSaveLearnedRules, true);
        assert.deepEqual((await reopened.get(mixedCaseRepo)).instructionMappings, [mapping]);
        assert.equal((await reopened.get(alias)).delivery, "batch");
        assert.equal(Object.keys((await store.readSettings()).repos).length, 1);
        assert.notEqual(Object.keys((await store.readSettings()).repos)[0], legacyKey);
        assert.ok(realpathSpy.mock.calls.some((call) => call.arguments[0] === path.join(mixedCaseRepo, ".git")));
        assert.ok(realpathSpy.mock.calls.some((call) => call.arguments[0] === path.join(alias, ".git")));
    } finally {
        Object.defineProperty(process, "platform", descriptor);
        realpathSpy.mock.restore();
        syncBuiltinESMExports();
    }
});

test("case-sensitive macOS repositories have separate settings and ambiguous legacy keys are not assigned", async (t) => {
    const parent = path.join(tmp, "case-sensitive-identities");
    const upper = path.join(parent, "Repo");
    const lower = path.join(parent, "repo");
    await mkdir(upper, { recursive: true });
    try {
        await mkdir(lower);
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") {
            t.skip("The test directory is on a case-insensitive filesystem.");
            return;
        }
        throw error;
    }
    await runGit(parent, ["init", "-q", "-b", "main", upper]);
    await runGit(parent, ["init", "-q", "-b", "main", lower]);
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
    assert.ok(descriptor);
    Object.defineProperty(process, "platform", { ...descriptor, value: "darwin" });
    try {
        await settings.update(upper, { delivery: "batch" });
        await settings.update(lower, { delivery: "ask" });
        const restarted = new SettingsService({ store: new Store(store.root) });
        assert.equal((await restarted.get(upper)).delivery, "batch");
        assert.equal((await restarted.get(lower)).delivery, "ask");
        const key = `local:${path.join(upper, ".git").toLowerCase()}`;
        await store.updateSettings((document) => { document.repos[key] = { delivery: "immediate" }; });
        const before = await store.readSettings();
        await assert.rejects(restarted.get(upper), /legacy repository settings path is ambiguous/);
        await assert.rejects(restarted.update(lower, { delivery: "immediate" }), /legacy repository settings path is ambiguous/);
        assert.deepEqual(await store.readSettings(), before);
        const originalRealpath = fs.promises.realpath;
        const realpathSpy = t.mock.method(fs.promises, "realpath", async (value: fs.PathLike, options?: fs.ObjectEncodingOptions | BufferEncoding | null) => {
            if (String(value) === path.join(lower, ".git")) throw Object.assign(new Error("access denied"), { code: "EACCES" });
            return originalRealpath(value, options);
        });
        syncBuiltinESMExports();
        try {
            await assert.rejects(restarted.get(upper), /could not be fully resolved/);
            await assert.rejects(restarted.update(upper, { delivery: "immediate" }), /could not be fully resolved/);
            assert.deepEqual(await store.readSettings(), before);
        } finally {
            realpathSpy.mock.restore();
            syncBuiltinESMExports();
        }
    } finally {
        Object.defineProperty(process, "platform", descriptor);
    }
});

test("local-only separate-Git-directory worktrees honor core.worktree and otherwise keep the checkout fallback", async () => {
    const main = path.join(tmp, "separate-primary-repo");
    const gitDir = path.join(tmp, "external-git-metadata");
    const worktree = path.join(tmp, "generated-separate-worktree-id");
    await git(tmp, "init", "-q", "-b", "main", "--separate-git-dir", gitDir, main);
    await git(main, "commit", "-q", "--allow-empty", "-m", "init");
    await git(main, "worktree", "add", "-q", "-b", "linked", worktree);

    const common = await git(worktree, "rev-parse", "--git-common-dir");
    const key = `local:${pathKey(path.resolve(worktree, common.stdout.trim()))}`;
    assert.deepEqual(await repoIdentity(main), { key, name: "separate-primary-repo" });
    assert.deepEqual(await repoIdentity(worktree), { key, name: "generated-separate-worktree-id" });

    await git(main, "config", "core.worktree", path.relative(gitDir, main));
    assert.deepEqual(await repoIdentity(main), { key, name: "separate-primary-repo" });
    assert.deepEqual(await repoIdentity(worktree), { key, name: "separate-primary-repo" });

    await git(main, "config", "core.worktree", "~self_review_no_such_user_7f2a/path");
    assert.equal((await git(worktree, "status", "--short")).ok, true, "the linked checkout remains usable");
    assert.deepEqual(await repoIdentity(worktree), { key, name: "generated-separate-worktree-id" }, "an unexpandable display hint keeps the checkout-name fallback");
});

test("local-only separate-Git-directory worktrees resolve core.worktree when the metadata directory is named .git", async () => {
    const main = path.join(tmp, "dotgit-primary-repo");
    const gitDir = path.join(tmp, "dotgit-metadata", ".git");
    const worktree = path.join(tmp, "generated-dotgit-worktree");
    await mkdir(path.dirname(gitDir));
    await git(tmp, "init", "-q", "-b", "main", "--separate-git-dir", gitDir, main);
    await git(main, "commit", "-q", "--allow-empty", "-m", "init");
    await git(main, "worktree", "add", "-q", "-b", "linked", worktree);

    const common = await git(worktree, "rev-parse", "--git-common-dir");
    const key = `local:${pathKey(path.resolve(worktree, common.stdout.trim()))}`;
    assert.deepEqual(await repoIdentity(main), { key, name: "dotgit-primary-repo" });
    assert.deepEqual(await repoIdentity(worktree), { key, name: "generated-dotgit-worktree" });
    await git(main, "config", "core.worktree", path.relative(gitDir, main));
    assert.deepEqual(await repoIdentity(main), { key, name: "dotgit-primary-repo" });
    assert.deepEqual(await repoIdentity(worktree), { key, name: "dotgit-primary-repo" });
});

test("local-only bare repository worktrees use the repository name without changing settings keys", async () => {
    const bare = path.join(tmp, "local-bare.git");
    const worktree = path.join(tmp, "generated-bare-worktree-id");
    await git(tmp, "clone", "--bare", "--quiet", repo, bare);
    await git(tmp, "--git-dir", bare, "remote", "remove", "origin");
    await git(tmp, "--git-dir", bare, "worktree", "add", "-q", "-b", "bare-worktree", worktree, "feature");

    const common = await git(worktree, "rev-parse", "--git-common-dir");
    const key = `local:${pathKey(path.resolve(worktree, common.stdout.trim()))}`;
    assert.deepEqual(await repoIdentity(bare), { key, name: "local-bare.git" });
    assert.deepEqual(await repoIdentity(worktree), { key, name: "local-bare.git" });
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const mapping = { pathPrefix: "src", instructionRoot: "src", splitLanguageSpecific: false };
    await settings.update(bare, { instructionMappings: [mapping] });
    assert.deepEqual((await settings.get(worktree)).instructionMappings, [mapping]);
});

test("SettingsService defaults learned-rule auto-save off and stores the boolean per repository", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const other = path.join(tmp, "other-repo");
    await runGit(tmp, ["init", "-q", "-b", "main", other]);

    const initial = { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false };
    assert.deepEqual(await settings.get(repo), initial);
    assert.deepEqual(await settings.update(repo, { dismissed: true }), { ...initial, dismissed: true }, "dismissing the prompt does not enable auto-save");
    assert.deepEqual(await settings.update(repo, { autoSaveLearnedRules: true }), { ...initial, autoSaveLearnedRules: true, configured: true, dismissed: true });
    assert.deepEqual(await new SettingsService({ store }).get(repo), { ...initial, autoSaveLearnedRules: true, configured: true, dismissed: true }, "the choice is stored, not cached");
    assert.deepEqual(await settings.update(repo, { dismissed: false }), { ...initial, autoSaveLearnedRules: true, configured: true }, "the prompt flag does not touch auto-save");
    assert.deepEqual(await settings.update(repo, { autoSaveLearnedRules: false }), { ...initial, configured: true }, "false is an explicit choice, not the unset state");
    assert.deepEqual(await settings.get(other), { repoName: "other-repo", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false }, "other repositories are unaffected");
    assert.deepEqual(await settings.update(other, { autoSaveLearnedRules: true }), { repoName: "other-repo", autoSaveLearnedRules: true, delivery: "immediate", instructionMappings: [], configured: true, dismissed: false });
    assert.equal((await settings.get(repo)).autoSaveLearnedRules, false);

    const saved = JSON.parse(await readFile(store.settingsFile(), "utf8"));
    assert.equal(saved.version, 1);
    assert.equal(Object.keys(saved.repos).length, 2);
});

test("SettingsService reads a remote-less identity once until its Git metadata changes", async () => {
    const { store } = fresh();
    const checkout = path.join(tmp, "identity-reuse");
    const elsewhere = path.join(tmp, "identity-reuse-main");
    await runGit(tmp, ["init", "-q", "-b", "main", checkout]);
    await mkdir(elsewhere);
    const calls: string[] = [];
    const settings = new SettingsService({
        store,
        git: { runGit: (cwd: string, args: string[], options?: { allowFail?: boolean }) => (calls.push(args.join(" ")), runGit(cwd, args, options)) },
    });
    const gitCalls = async (action: () => Promise<unknown>) => {
        calls.length = 0;
        await action();
        return [...calls];
    };
    const remote = "config --get remote.origin.url";

    assert.equal((await gitCalls(() => settings.get(checkout))).length, 4, "the first read resolves the local identity");
    assert.deepEqual(await gitCalls(() => settings.get(checkout)), [remote], "later reads only check the remote");
    assert.deepEqual(await gitCalls(() => settings.update(checkout, { delivery: "batch" })), [remote], "an update returns settings for the identity it wrote");

    await git(checkout, "config", "core.worktree", elsewhere);
    assert.equal((await settings.get(checkout)).repoName, "identity-reuse-main", "a config change is read again");
    assert.deepEqual(await gitCalls(() => settings.get(checkout)), [remote]);

    await git(checkout, "remote", "add", "origin", "https://github.com/owner/renamed.git");
    assert.equal((await settings.get(checkout)).repoName, "renamed", "a new origin applies at once");
});

test("SettingsService rereads a remote-less identity whose Git config includes another file", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    for (const [form, key] of [["include", "include.path"], ["includeIf", "includeIf.onbranch:main.path"]]) {
        const checkout = path.join(tmp, `identity-${form}`);
        const included = path.join(tmp, `identity-${form}.gitconfig`);
        const worktree = (name: string) => `[core]\n\tworktree = ${path.join(tmp, name).replace(/\\/g, "/")}\n`;
        for (const name of ["first", "second", "third"]) await mkdir(path.join(tmp, `${form}-${name}`));
        await runGit(tmp, ["init", "-q", "-b", "main", checkout]);
        await writeFile(included, worktree(`${form}-first`));
        await git(checkout, "config", key, included.replace(/\\/g, "/"));

        assert.equal((await settings.get(checkout)).repoName, `${form}-first`);
        await writeFile(included, worktree(`${form}-second`));
        assert.equal((await settings.get(checkout)).repoName, `${form}-second`, `${form}: a change only in the included file is read`);
        await writeFile(included, worktree(`${form}-third`));
        assert.equal((await settings.update(checkout, { delivery: "batch" })).repoName, `${form}-third`, `${form}: an update reports the current name`);
    }
});

test("SettingsService retries a remote-less identity after a transient Git lookup failure", async (t) => {
    for (const lookup of ["core.worktree", "--is-bare-repository"]) {
        for (const action of ["get", "update"]) {
            await t.test(`${lookup} recovers on ${action}`, async () => {
                const { store } = fresh();
                const checkout = path.join(tmp, `identity-failure-${seq}`);
                const elsewhere = path.join(tmp, `identity-recovered-${seq}`);
                await runGit(tmp, ["init", "-q", "-b", "main", checkout]);
                if (lookup === "core.worktree") {
                    await mkdir(elsewhere);
                    await git(checkout, "config", "core.worktree", elsewhere);
                } else {
                    await git(checkout, "config", "core.bare", "true");
                }
                let fail = true;
                const settings = new SettingsService({
                    store,
                    git: { runGit: async (cwd, args, options) => {
                        if (fail && args.at(-1) === lookup) {
                            fail = false;
                            return { ok: false, stdout: "", stderr: "injected transient identity read failure" };
                        }
                        return runGit(cwd, args, options);
                    } },
                });
                assert.equal((await settings.get(checkout)).repoName, path.basename(checkout), "the failed read retains the current-request fallback");
                assert.equal(fail, false, "the identity lookup must hit the injected failure");
                const recovered = action === "get"
                    ? await settings.get(checkout)
                    : await settings.update(checkout, { delivery: "batch" });
                const expected = lookup === "core.worktree" ? path.basename(elsewhere) : ".git";
                assert.equal(recovered.repoName, expected, "the next request must reread the recovered identity");
                if (action === "update") {
                    assert.deepEqual(Object.values((await store.readSettings()).repos).map((entry) => entry.name), [expected]);
                }
            });
        }
    }
});

test("SettingsService shares a choice between clones of the same remote", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    const first = path.join(tmp, "clone-a");
    const second = path.join(tmp, "clone-b");
    for (const [dir, url] of [[first, "https://github.com/Owner/Repo.git"], [second, "git@github.com:owner/repo.git"]]) {
        await runGit(tmp, ["init", "-q", "-b", "main", dir]);
        await git(dir, "remote", "add", "origin", url);
    }
    const mappings = [
        { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
        { pathPrefix: "src/Services", instructionRoot: "src/Services", splitLanguageSpecific: false },
    ];
    await settings.update(first, { autoSaveLearnedRules: true, instructionMappings: mappings });
    assert.deepEqual(await settings.get(second), {
        repoName: "repo", autoSaveLearnedRules: true, delivery: "immediate", instructionMappings: mappings,
        pathCaseSensitive: process.platform !== "win32" && process.platform !== "darwin", configured: true, dismissed: false,
    });
});

test("instruction mappings select the longest whole path prefix", () => {
    const root = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true };
    const services = { pathPrefix: "src/Services", instructionRoot: "src/Services", splitLanguageSpecific: false };
    const nemo = { pathPrefix: "src/Services/NeMo", instructionRoot: "src/Services/NeMo", splitLanguageSpecific: true };
    assert.equal(selectInstructionMapping([root, services, nemo], "src/Services/NeMo/Rules.cs"), nemo);
    assert.equal(selectInstructionMapping([root, services, nemo], "src/Services/Nemotron/Rules.cs"), services);
    assert.equal(selectInstructionMapping([root, services, nemo], "tests/Rules.cs"), root);
    assert.equal(selectInstructionMapping([services, nemo], "tests/Rules.cs"), null);
});

test("repository settings accept older payloads without path case metadata", () => {
    const legacy = {
        repoName: "repo", autoSaveLearnedRules: false, delivery: "immediate",
        instructionMappings: [], configured: false, dismissed: false,
    };
    assert.deepEqual(repoSettings(legacy), legacy);
    assert.equal(repoSettings({ ...legacy, pathCaseSensitive: true }).pathCaseSensitive, true);
    assert.throws(() => repoSettings({ ...legacy, pathCaseSensitive: "yes" }), /Invalid repository settings response/);
});

test("SettingsService rejects invalid updates without writing anything", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    for (const patch of [undefined, {}, { learning: "auto" }, { expectedInstructionMappings: [] }, { autoSaveLearnedRules: "yes" }, { autoSaveLearnedRules: null }, { dismissed: "yes" }, { dismissed: 1 }, { dismissed: null }, { autoSaveLearnedRules: true, dismissed: "no" }, { delivery: "later" }, { delivery: null }, { delivery: 1 }, { autoSaveLearnedRules: true, delivery: "later" }]) {
        await assert.rejects(() => settings.update(repo, patch), (error) => errorHasCode(error, "invalid_input"), JSON.stringify(patch));
    }
    assert.deepEqual(await settings.get(repo), { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false });
    await assert.rejects(() => access(store.settingsFile()), { code: "ENOENT" });
});

test("SettingsService keeps every explicit comment concurrency, including serial", async () => {
    const { store } = fresh();
    const settings = new SettingsService({ store });
    for (const limit of [2, 4, 1]) {
        await settings.update(repo, { commentConcurrency: limit });
        assert.equal((await new SettingsService({ store: new Store(store.root) }).get(repo)).commentConcurrency, limit);
    }
    await settings.update(repo, { delivery: "batch" });
    assert.equal((await settings.get(repo)).commentConcurrency, 1, "other updates keep the serial choice");
});

test("an unreadable or hand-edited settings file never blocks reading the effective settings", async () => {
    const { store } = fresh();
    await mkdir(store.root, { recursive: true });
    await writeFile(store.settingsFile(), "{ not json");
    const logs: string[] = [];
    const settings = new SettingsService({ store, log: (m) => logs.push(m) });
    assert.deepEqual(await settings.get(repo), { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^settings unreadable: /);

    const { key } = await repoIdentity(repo);
    await writeFile(store.settingsFile(), JSON.stringify({ version: 1, repos: { [key]: { learning: "loud", promptDismissed: "yes" } } }));
    assert.deepEqual(await settings.get(repo), { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false }, "unknown legacy values are ignored");
});

test("Delivery hands the repository's auto-save boolean to the prompt and falls back to off when it cannot be read", async () => {
    const { service } = fresh();
    const { reviewId, thread } = await commentThread(service);
    const { repoRoot } = await service.getReview(reviewId);

    const deliver = async (autoSaveLearnedRules?: (root: string) => Promise<boolean>) => {
        const { message } = await service.addMessage(reviewId, thread.threadId, { body: "Check this preference", author: "user" });
        const sent: SendOptions[] = [];
        const logs: Array<{ text: string; level?: string }> = [];
        const delivery = new Delivery({
            service,
            send: async (opts) => {
                sent.push(opts);
                return `sm-${sent.length}`;
            },
            log: (text, level) => logs.push({ text, level }),
            ...(autoSaveLearnedRules ? { autoSaveLearnedRules } : {}),
        });
        await delivery.deliver(reviewId, thread.threadId, message.messageId, "inst");
        return { prompt: required(sent[0]).prompt, logs };
    };
    const off = /Auto-save learned rules is off/;

    assert.match((await deliver()).prompt, off, "no provider means off");
    const asked: string[] = [];
    assert.match((await deliver(async (root: string) => (asked.push(root), false))).prompt, off);
    assert.deepEqual(asked, [repoRoot]);
    assert.match((await deliver(async () => true)).prompt, /Auto-save learned rules is on/);

    const failed = await deliver(async () => {
        throw new Error("settings offline");
    });
    assert.match(failed.prompt, off);
    assert.deepEqual(failed.logs.map((l) => l.level), ["warning"]);
    assert.match(failed.logs[0].text, /could not read the learning setting, using off: settings offline/);
});

test("the settings API stores the auto-save boolean per repository and the next comment is delivered with it", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const sent: SendOptions[] = [];
    const delivery = new Delivery({
        service,
        send: async (opts) => {
            sent.push(opts);
            return `sm-${sent.length}`;
        },
        autoSaveLearnedRules: async (repoRoot) => (await settings.get(repoRoot)).autoSaveLearnedRules,
    });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main" });

    await withServer({ instanceId: "inst-settings", getReviewId: () => reviewId, service, delivery, settings }, async ({ headers, state, post }) => {
        const initial = await state();
        assert.deepEqual(initial.settings, { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false });
        assert.equal(required(initial.review).scope, "all");

        const chosen = await post("/api/settings", { autoSaveLearnedRules: false });
        assert.equal(chosen.status, 200);
        assert.deepEqual(chosen.json, { repoName: "proj", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: true, dismissed: false });
        assert.deepEqual((await state()).settings, chosen.json);
        assert.deepEqual((await post("/api/settings", { dismissed: true })).json, { ...chosen.json, dismissed: true });

        for (const body of [{}, { learning: "auto" }, { autoSaveLearnedRules: "yes" }, { autoSaveLearnedRules: null }, { dismissed: "yes" }, { delivery: "later" }]) {
            const rejected = await post("/api/settings", body);
            assert.equal(rejected.status, 400, JSON.stringify(body));
            assert.equal(required(required(rejected.json).error).code, "invalid_input");
        }
        assert.equal((await post("/api/settings", { autoSaveLearnedRules: true }, { "Content-Type": "application/json" })).status, 403, "the token header is required");
        assert.equal((await post("/api/settings", { autoSaveLearnedRules: true }, { ...headers, "Content-Type": "text/plain" })).status, 415);
        assert.equal((await post("/api/settings", { autoSaveLearnedRules: true }, { ...headers, Origin: "http://evil.example" })).status, 403);
        assert.equal(required((await state()).settings).autoSaveLearnedRules, false, "rejected requests change nothing");

        assert.equal((await post("/api/settings", { autoSaveLearnedRules: true })).status, 200);
        assert.equal((await post("/api/threads", { kind: "file", path: "a.cs", body: "Prefer early returns" })).status, 200);
        await waitFor(() => sent.length === 1, "the comment to be delivered");
        assert.match(required(sent[0]).prompt, /Auto-save learned rules is on/);
    });
});

test("the scope API switches the served review and keeps the repository setting", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const delivery = new Delivery({ service, send: async () => "sm-1" });
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    let currentId = allId;
    const events: Array<{ reviewId: string; reason: string }> = [];
    service.on("changed", (event: { reviewId: string; reason: string }) => events.push(event));

    await withServer(
        { instanceId: "inst-scope", getReviewId: () => currentId, service, delivery, settings, onReviewChange: (id) => { currentId = id; } },
        async ({ state, post }) => {
            await post("/api/settings", { autoSaveLearnedRules: true });
            for (const body of [{}, { scope: "bogus" }, { scope: null }, { scope: ["all"] }]) {
                const rejected = await post("/api/scope", body);
                assert.equal(rejected.status, 400, JSON.stringify(body));
                assert.equal(required(required(rejected.json).error).code, "invalid_input");
            }
            assert.equal(currentId, allId);

            const same = await post("/api/scope", { scope: "all" });
            assert.deepEqual(same.json, { reviewId: allId, scope: "all" });
            assert.equal(events.some((e) => e.reason === "scope"), false, "staying on the same scope announces nothing");

            const switched = await post("/api/scope", { scope: "pending" });
            assert.equal(switched.status, 200);
            assert.equal(required(switched.json).scope, "pending");
            const switchedId = required(required(switched.json).reviewId);
            assert.match(switchedId, /^proj-feature-pending-/);
            assert.equal(currentId, switchedId);
            assert.deepEqual(events.filter((event) => event.reason === "scope"), [{ reviewId: switchedId, reason: "scope" }]);

            const view = await state();
            assert.deepEqual([required(view.review).reviewId, required(view.review).scope], [switchedId, "pending"]);
            assert.equal(required(view.settings).autoSaveLearnedRules, true, "the setting belongs to the repository, not the scope");

            assert.deepEqual((await post("/api/scope", { scope: "all" })).json, { reviewId: allId, scope: "all" });
            assert.equal(required((await state()).review).reviewId, allId);
        },
    );
});

test("after a scope switch, a write from a page still showing the previous review is refused", async () => {
    const { store, service } = fresh();
    const settings = new SettingsService({ store });
    const delivery = new Delivery({ service, send: async () => "sm-1" });
    const allId = await service.ensureReview({ repoPath: repo, base: "main" });
    let currentId = allId;

    await withServer(
        { instanceId: "inst-stale", getReviewId: () => currentId, service, delivery, settings, onReviewChange: (id) => { currentId = id; } },
        async ({ headers, post }) => {
            const switched = await post("/api/scope", { scope: "pending" }, { ...headers, "X-MR-Review": allId });
            const pendingId = required(required(switched.json).reviewId);
            assert.notEqual(pendingId, allId);

            const comment = { kind: "file", path: "a.cs", body: "Meant for the all review", clientRequestId: "c-stale" };
            const stale = await post("/api/threads", comment, { ...headers, "X-MR-Review": allId });
            assert.equal(stale.status, 409);
            assert.equal(required(required(stale.json).error).code, "conflict");
            assert.equal((await service.getReview(allId)).threads.length, 0);
            assert.equal((await service.getReview(pendingId)).threads.length, 0, "nothing lands in the review that replaced it");

            const current = await post("/api/threads", { ...comment, clientRequestId: "c-current" }, { ...headers, "X-MR-Review": pendingId });
            assert.equal(current.status, 200);
            assert.equal((await service.getReview(pendingId)).threads.length, 1);
        },
    );
});

test("the settings and scope endpoints say so when the host does not provide them", async () => {
    const { service } = fresh();
    const delivery = new Delivery({ service, send: async () => "sm-1" });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main" });

    await withServer({ instanceId: "inst-bare", getReviewId: () => reviewId, service, delivery }, async ({ state, post }) => {
        assert.equal((await state()).settings, null);
        const settings = await post("/api/settings", { autoSaveLearnedRules: true });
        assert.equal(settings.status, 501);
        assert.equal(required(required(settings.json).error).code, "unsupported");
        assert.equal((await post("/api/scope", { scope: "bogus" })).status, 400, "validation comes first");
        assert.equal((await post("/api/scope", { scope: "pending" })).status, 501);
    });
});

test("a failing settings read leaves the review usable", async () => {
    const { service } = fresh();
    const delivery = new Delivery({ service, send: async () => "sm-1" });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main" });
    const logs: Array<{ m: string; level?: string }> = [];
    const settings = new SettingsService({ store: service.store });
    Object.defineProperty(settings, "get", {
        value: async () => {
            throw new Error("settings disk error");
        },
    });

    await withServer({ instanceId: "inst-failing", getReviewId: () => reviewId, service, delivery, settings, log: (m, level) => logs.push({ m, level }) }, async ({ state }) => {
        const view = await state();
        assert.equal(view.settings, null);
        assert.equal(required(view.review).reviewId, reviewId);
    });
    assert.ok(logs.some(({ m, level }) => level === "warning" && /could not read settings: settings disk error/.test(m)));
});

test("retired historical commit reviews stay on disk but are never reopened, refreshed, or written as All/Pending reviews", async () => {
    const { store, service } = fresh();
    const { reviewId, thread } = await commentThread(service, "Old local note");
    await store.updateReview(reviewId, (current) => {
        const review = required(current);
        const retired = { ...review, scope: "commit", commit: required(review.git).headCommit } as Review & { commit: string };
        return { review: retired };
    });
    const retired = /historical single-commit review.*local notes remain stored/;
    const rejects = (promise: Promise<unknown>) => assert.rejects(promise, (error) =>
        errorHasCode(error, "unsupported") && error instanceof Error && retired.test(error.message));
    await rejects(service.ensureReview({ reviewId }));
    await rejects(service.refresh(reviewId));
    await rejects(service.openSibling(reviewId, "pending"));
    await rejects(service.createThread(reviewId, { kind: "overview", body: "New note", author: "user" }));
    await rejects(service.addMessage(reviewId, thread.threadId, { author: "user", body: "Reply" }));
    await rejects(service.setThreadStatus(reviewId, thread.threadId, "resolved"));
    await rejects(service.updateDescription(reviewId, { body: "New description", expectedVersion: 0 }));
    assert.equal(scopeOf(await service.getReview(reviewId)), "all", "the UI scope helper never presents commit as a selectable scope");

    const stored = required(await store.readReview(reviewId)) as Review & { commit: string };
    assert.equal(stored.scope, "commit");
    assert.deepEqual(stored.threads.map((t) => t.messages.map((m) => m.body)), [["Old local note"]], "retired notes are preserved untouched");
    assert.deepEqual(stored.threads.map((t) => t.status), [thread.status], "retired thread statuses are unchanged");
    assert.equal(stored.description ?? null, null, "retired descriptions are unchanged");

    const other = fresh();
    const allId = await other.service.ensureReview({ repoPath: repo, base: "main" });
    const delivery = new Delivery({ service: other.service, send: async () => "sm-1" });
    await withServer({ instanceId: "inst-retired", getReviewId: () => allId, service: other.service, delivery }, async ({ post }) => {
        const commit = await post("/api/scope", { scope: "commit", commit: stored.commit });
        assert.equal(commit.status, 400);
        assert.match(required(required(commit.json).error).message, /scope must be one of all, pending/);
    });
});