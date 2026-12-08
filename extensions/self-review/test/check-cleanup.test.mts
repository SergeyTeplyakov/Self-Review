import assert from "node:assert/strict";
import { closeSync, constants, openSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { restoreFile, runWithCleanup } from "../scripts/check-cleanup.mjs";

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

test("restoring a fixture waits out a transient exclusive lock", {
    skip: process.platform !== "win32" && "exclusive share modes are Windows-only",
}, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "self-review-restore-"));
    let lock: number | undefined;
    t.after(async () => {
        if (lock !== undefined) closeSync(lock);
        await rm(root, { recursive: true, force: true });
    });
    const file = path.join(root, "styles.css");
    const original = Buffer.from("body {}\n");
    await writeFile(file, Buffer.concat([original, Buffer.from("\n")]));
    // libuv's UV_FS_O_EXLOCK opens without sharing, like a sync client or
    // scanner holding the file.
    lock = openSync(file, constants.O_RDONLY | 0x10000000);
    await assert.rejects(writeFile(file, original), { code: "EBUSY" });
    await assert.rejects(restoreFile(file, original, { timeoutMs: 100, retryDelayMs: 10 }), { code: "EBUSY" });

    setTimeout(() => {
        closeSync(lock!);
        lock = undefined;
    }, 300);
    await restoreFile(file, original, { timeoutMs: 10_000, retryDelayMs: 10 });
    assert.deepEqual(await readFile(file), original);
});
