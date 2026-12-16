import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git, ReviewService, SettingsService, Store } from "./modules.mjs";

async function branch(t: TestContext) {
    const repoRoot = await mkdtemp(path.join(os.tmpdir(), "file-history-"));
    t.after(() => rm(repoRoot, { recursive: true, force: true, maxRetries: 5 }));
    const run = (...args: string[]) => git.runGit(repoRoot, ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
        "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args]);
    const put = (name: string, contents: string | Buffer) => writeFile(path.join(repoRoot, name), contents);
    const commit = async (subject: string) => {
        await run("add", ".");
        await run("commit", "-qm", subject);
    };
    const history = async (paths?: string[]) => {
        const { baseCommit, headCommit, files, headPaths } = await git.captureSnapshot({ repoRoot, base: "main", paths });
        const commits = await git.branchFileHistory(repoRoot, baseCommit, headCommit, files, headPaths);
        return commits.map(c => [c.subject, c.paths.sort()] as const);
    };
    await run("init", "-qb", "main");
    await run("commit", "--allow-empty", "-qm", "base");
    await run("checkout", "-qb", "feature");
    return { repoRoot, run, put, commit, history };
}

async function reviewedPending(repoRoot: string) {
    const store = new Store(path.join(repoRoot, ".git", "reviews"));
    const service = new ReviewService({ store, settings: new SettingsService({ store }) });
    const reviewId = await service.ensureReview({ repoPath: repoRoot, scope: "pending" });
    await store.updateReview(reviewId, review => {
        assert.ok(review);
        review.agentReviews = [{ runId: "one", owner: "test", revisionId: "r1", createdAt: new Date().toISOString(),
            results: [], models: ["test"], intent: "", focus: "review", claimPid: process.pid, state: "completed" }];
        return { review };
    });
    return { service, reviewId };
}

test("Since last review compares a staged deletion and its untracked replacement as one path", async t => {
    const { repoRoot, run, put, commit } = await branch(t);
    await put("a.txt", "original\n");
    await commit("original");
    await run("rm", "a.txt");
    await put("a.txt", "replacement\n");
    const { service, reviewId } = await reviewedPending(repoRoot);
    const changed = async () => {
        await service.refresh(reviewId);
        return (await service.fileHistory(reviewId)).changed;
    };
    await put("b.txt", "other\n");
    assert.deepEqual(await changed(), ["b.txt"]);
    await put("a.txt", "edited\n");
    assert.deepEqual(await changed(), ["a.txt", "b.txt"]);
    await rm(path.join(repoRoot, "a.txt"));
    assert.deepEqual(await changed(), ["a.txt", "b.txt"]);
});

test("Since last review ignores staging but keeps edits and binary deletions against a changed base", async t => {
    const { repoRoot, run, put, commit } = await branch(t);
    await put("removed.bin", "\0first");
    await commit("first binary");
    await rm(path.join(repoRoot, "removed.bin"));
    await put("staged.txt", "one line");
    await put("edited.txt", "one line\n");
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
    await put("image.png", png);
    const { service, reviewId } = await reviewedPending(repoRoot);
    await put("edited.txt", "one line");
    await run("add", "staged.txt", "edited.txt", "image.png");
    await service.refresh(reviewId);
    const staged = await service.fileHistory(reviewId);
    await put("removed.bin", "\0second");
    await run("commit", "-qm", "replace binary", "--", "removed.bin");
    await rm(path.join(repoRoot, "removed.bin"));
    await put("image.png", Buffer.concat([png, Buffer.from([2])]));
    await service.refresh(reviewId);
    const advanced = await service.fileHistory(reviewId);
    assert.deepEqual([staged.changed, advanced.changed], [["edited.txt"], ["edited.txt", "image.png", "removed.bin"]]);
});

test("Since last review batches image comparisons instead of starting Git for each staged image", async t => {
    const { repoRoot, run, put } = await branch(t);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    for (let i = 0; i < 24; i++) await put(`${i}.png`, Buffer.concat([png, Buffer.from([i])]));
    const { service, reviewId } = await reviewedPending(repoRoot);
    await put("3.png", Buffer.concat([png, Buffer.from([42])]));
    await run("add", ".");
    await service.refresh(reviewId);

    const trace = path.join(repoRoot, ".git", "history-trace.json");
    const previous = process.env.GIT_TRACE2_EVENT;
    process.env.GIT_TRACE2_EVENT = trace;
    try {
        assert.deepEqual((await service.fileHistory(reviewId)).changed, ["3.png"]);
        const reads = (await readFile(trace, "utf8")).trim().split("\n").filter(line => {
            const event: { event: string; argv?: string[] } = JSON.parse(line);
            return event.event === "start" && event.argv?.includes("cat-file");
        }).length;
        assert.ok(reads > 0 && reads <= 2, `expected a batch lookup, got ${reads} Git processes`);
    } finally {
        if (previous === undefined) delete process.env.GIT_TRACE2_EVENT;
        else process.env.GIT_TRACE2_EVENT = previous;
    }
});

test("a lazy history lookup follows the captured rename until the next refresh", async t => {
    const { repoRoot, run, put, commit } = await branch(t);
    const store = new Store(path.join(repoRoot, ".git", "reviews"));
    const service = new ReviewService({ store, settings: new SettingsService({ store }) });
    await put("one.txt", "original\n");
    await commit("add");
    await run("mv", "one.txt", "two.txt");
    const reviewId = await service.ensureReview({ repoPath: repoRoot, base: "main" });
    await run("mv", "two.txt", "one.txt");
    const captured = await service.fileHistory(reviewId);
    assert.deepEqual(captured.headPaths, [["two.txt", "one.txt"]]);
    assert.deepEqual(captured.commits.map(c => c.paths), [["two.txt"]]);
    await service.refresh(reviewId);
    const refreshed = await service.fileHistory(reviewId);
    assert.equal(refreshed.headPaths, undefined);
    assert.deepEqual(refreshed.commits.map(c => c.paths), [["one.txt"]]);
});

test("commit filters follow staged and chained renames through a merge and path reuse", async t => {
    const { run, put, commit, history } = await branch(t);
    await put("original.txt", "original\n");
    await commit("add original");
    await run("mv", "original.txt", "middle name.txt");
    assert.deepEqual(await history(), [["add original", ["middle name.txt"]]]);
    await commit("rename once");
    assert.deepEqual(await history(), [["rename once", ["middle name.txt"]], ["add original", ["middle name.txt"]]]);
    await run("mv", "middle name.txt", "final.txt");
    await commit("rename twice");
    await put("original.txt", "unrelated replacement\n");
    await commit("reuse original name");
    const expected = [
        ["reuse original name", ["original.txt"]],
        ["rename twice", ["final.txt"]],
        ["rename once", ["final.txt"]],
        ["add original", ["final.txt"]],
    ];
    assert.deepEqual(await history(), expected);
    await run("checkout", "-qb", "integration", "main");
    await run("merge", "--no-ff", "-qm", "merge feature", "feature");
    assert.deepEqual(await history(), [["merge feature", ["final.txt", "original.txt"]], ...expected]);
});

test("commit filters stop at additions and do not follow a reused source or destination", async t => {
    const { repoRoot, run, put, commit, history } = await branch(t);
    await put("a.txt", "original\n");
    await commit("add original");
    await run("mv", "a.txt", "b.txt");
    await commit("rename original");
    await run("rm", "-q", "b.txt");
    await commit("remove original");
    await put("b.txt", "untracked reuse\n");
    assert.deepEqual(await history(), []);
    await run("add", "-N", "b.txt");
    assert.deepEqual(await history(), []);
    await run("rm", "--cached", "b.txt");
    await rm(path.join(repoRoot, "b.txt"));
    await put("a.txt", "replacement\n");
    await commit("replacement");
    assert.deepEqual(await history(), [["replacement", ["a.txt"]]]);
    await run("mv", "a.txt", "b.txt");
    await commit("move replacement");
    assert.deepEqual(await history(), [["move replacement", ["b.txt"]], ["replacement", ["b.txt"]]]);
    await run("rm", "--cached", "b.txt");
    await put("a.txt", "untracked reuse\n");
    assert.deepEqual(await history(), [["move replacement", ["b.txt"]], ["replacement", ["b.txt"]]]);
});

test("a deleted file keeps its base name across renames and stops at deletion even when the name is reused", async t => {
    const { run, put, commit, history } = await branch(t);
    await run("checkout", "-q", "main");
    await put("base.txt", "original\n");
    await commit("base file");
    await run("checkout", "-qb", "rename-and-delete");
    await run("mv", "base.txt", "middle.txt");
    await commit("rename");
    await put("middle.txt", "edited\n");
    await commit("edit");
    await run("mv", "middle.txt", "last.txt");
    await commit("rename again");
    await run("rm", "last.txt");
    const expected = [["rename again", ["base.txt"]], ["edit", ["base.txt"]], ["rename", ["base.txt"]]];
    assert.deepEqual(await history(), expected);
    await commit("delete");
    await put("last.txt", "replacement\n");
    await commit("reuse");
    assert.deepEqual(await history(), [["reuse", ["last.txt"]], ["delete", ["base.txt"]], ...expected]);
    await run("checkout", "-qb", "integration", "main");
    await run("merge", "--no-ff", "-qm", "merge", "rename-and-delete");
    assert.deepEqual(await history(), [
        ["merge", ["base.txt", "last.txt"]], ["reuse", ["last.txt"]], ["delete", ["base.txt"]], ...expected,
    ]);
});

test("deletions on an older fork follow base renames but not a later reuse of the same path", async t => {
    const { run, put, commit, history } = await branch(t);
    await run("checkout", "-q", "main");
    await put("original.txt", "shared\n");
    await put("reused.txt", "old\n");
    await commit("shared ancestor");
    await run("branch", "side");
    await run("mv", "original.txt", "base.txt");
    await run("rm", "reused.txt");
    await commit("rename and remove on main");
    await put("reused.txt", "new\n");
    await commit("replace on main");
    await run("checkout", "-q", "side");
    await run("rm", "original.txt", "reused.txt");
    await commit("side deletion");
    await run("checkout", "-qb", "integration", "main");
    await run("merge", "--no-commit", "-s", "ours", "side");
    await run("rm", "base.txt", "reused.txt");
    await commit("merge");
    assert.deepEqual(await history(), [["merge", ["base.txt", "reused.txt"]], ["side deletion", ["base.txt"]]]);
});

test("simultaneous renames preserve both paths and earlier file identities", async t => {
    const { run, put, commit, history } = await branch(t);
    await put("left.ts", "left file\n".repeat(120));
    await put("right.ts", "right file\n".repeat(120));
    await commit("add both");
    await put("left.ts", "left file\n".repeat(121));
    await commit("edit left");
    await run("mv", "left.ts", "tmp.ts");
    await run("mv", "right.ts", "left.ts");
    await run("mv", "tmp.ts", "right.ts");
    assert.deepEqual(await history(["right.ts"]), [["edit left", ["right.ts"]], ["add both", ["right.ts"]]]);
    await commit("swap");
    assert.deepEqual(await history(), [
        ["swap", ["left.ts", "right.ts"]], ["edit left", ["right.ts"]], ["add both", ["left.ts", "right.ts"]],
    ]);
});

test("a merge retaining both rename destinations keeps both paths on their shared history", async t => {
    const { run, put, commit, history } = await branch(t);
    await put("original.txt", "original\n");
    await commit("add original");
    await put("original.txt", "edited\n");
    await commit("edit original");
    await run("branch", "other");
    await run("mv", "original.txt", "left.txt");
    await commit("rename left");
    await run("checkout", "-q", "other");
    await run("mv", "original.txt", "right.txt");
    await commit("rename right");
    await run("checkout", "-q", "feature");
    await run("merge", "--no-commit", "-s", "ours", "other");
    await run("checkout", "other", "--", "right.txt");
    await commit("retain both");
    const bySubject = Object.fromEntries(await history());
    assert.deepEqual(bySubject["rename left"], ["left.txt"]);
    assert.deepEqual(bySubject["rename right"], ["right.txt"]);
    assert.deepEqual(bySubject["edit original"], ["left.txt", "right.txt"]);
    assert.deepEqual(bySubject["add original"], ["left.txt", "right.txt"]);
});
