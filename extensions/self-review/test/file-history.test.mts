import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git } from "./modules.mjs";

async function branch(t: TestContext) {
    const repoRoot = await mkdtemp(path.join(os.tmpdir(), "file-history-"));
    t.after(() => rm(repoRoot, { recursive: true, force: true, maxRetries: 5 }));
    const run = (...args: string[]) => git.runGit(repoRoot, ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
        "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args]);
    const put = (name: string, contents: string) => writeFile(path.join(repoRoot, name), contents);
    const commit = async (subject: string) => {
        await run("add", ".");
        await run("commit", "-qm", subject);
    };
    const history = async () => {
        const { baseCommit, headCommit, files } = await git.captureSnapshot({ repoRoot, base: "main" });
        const commits = await git.branchFileHistory(repoRoot, baseCommit, headCommit, files);
        return commits.map(c => [c.subject, c.paths.sort()] as const);
    };
    await run("init", "-qb", "main");
    await run("commit", "--allow-empty", "-qm", "base");
    await run("checkout", "-qb", "feature");
    return { run, put, commit, history };
}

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
    const { run, put, commit, history } = await branch(t);
    await put("a.txt", "original\n");
    await commit("add original");
    await run("mv", "a.txt", "b.txt");
    await commit("rename original");
    await run("rm", "-q", "b.txt");
    await commit("remove original");
    await put("a.txt", "replacement\n");
    await commit("replacement");
    assert.deepEqual(await history(), [["replacement", ["a.txt"]]]);
    await run("mv", "a.txt", "b.txt");
    await commit("move replacement");
    assert.deepEqual(await history(), [["move replacement", ["b.txt"]], ["replacement", ["b.txt"]]]);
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
