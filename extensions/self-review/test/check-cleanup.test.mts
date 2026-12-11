import assert from "node:assert/strict";
import { closeSync, constants, openSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { runWithCleanup } from "../scripts/check-cleanup.mjs";
import { checkBuildWatcher } from "../scripts/test-build-watcher.mjs";
import { createWatcherFixture, watcherDistribution } from "../scripts/watcher-fixture.mjs";

test("check cleanup runs every step and keeps the check's failure first", async () => {
    const checkFailure = new Error("hot reload was not observed");
    const restoreFailure = new Error("restore failed");
    const ran: string[] = [];
    const rejection: unknown = await runWithCleanup(async () => { throw checkFailure; }, [
        async () => { ran.push("restore"); throw restoreFailure; },
        async () => { ran.push("build"); },
    ]).then(() => undefined, (error: unknown) => error);
    assert.deepEqual(ran, ["restore", "build"]);
    assert.ok(rejection instanceof AggregateError);
    assert.deepEqual(rejection.errors, [checkFailure, restoreFailure]);

    await assert.rejects(runWithCleanup(async () => { throw checkFailure; }, [async () => {}]),
        (error) => error === checkFailure);
    await assert.rejects(runWithCleanup(async () => {}, [async () => { throw restoreFailure; }]),
        (error) => error === restoreFailure);
});

test("watcher publication refuses an unowned output directory without modifying it", async (t) => {
    const root = await mkdtemp(path.join(process.cwd(), ".build", "watcher-check-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const unrelated = path.join(root, "unrelated.txt");
    await writeFile(unrelated, "keep");
    assert.throws(() => watcherDistribution(process.cwd(), root));
    await assert.rejects(checkBuildWatcher(root));
    assert.equal(await readFile(unrelated, "utf8"), "keep");
    assert.throws(() => watcherDistribution(process.cwd(), path.join(process.cwd(), "extensions", "self-review")));
});

test("a lasting fixture lock fails cleanup without changing the checkout distribution", {
    skip: process.platform !== "win32" && "exclusive share modes are Windows-only",
}, async (t) => {
    const fixtureRoot = createWatcherFixture(process.cwd());
    const realDist = path.join(process.cwd(), "extensions", "self-review", "dist");
    const realStyle = path.join(realDist, "web", "styles.css");
    const sourceStyle = path.join(process.cwd(), "extensions", "self-review", "web", "styles.css");
    const original = await readFile(realStyle);
    const originalSource = await readFile(sourceStyle);
    const version = await readFile(path.join(realDist, "version.json"));
    let lock: number | undefined;
    t.after(async () => {
        if (lock !== undefined) closeSync(lock);
        await rm(fixtureRoot, { recursive: true, force: true });
    });
    await assert.rejects(checkBuildWatcher(fixtureRoot, (file) => {
        assert.equal(file, path.join(fixtureRoot, "dist", "web", "styles.css"));
        // Hold the lock after verified publication and beyond the entire cleanup budget.
        lock = openSync(file, constants.O_RDONLY | 0x10000000);
    }), { code: "EBUSY" });
    assert.ok(lock !== undefined);
    assert.deepEqual(await readFile(realStyle), original);
    assert.deepEqual(await readFile(sourceStyle), originalSource);
    assert.deepEqual(await readFile(path.join(realDist, "version.json")), version);
});
