import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, constants, openSync, statSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runWithCleanup } from "../scripts/check-cleanup.mjs";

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

test("a lasting fixture lock fails cleanup without changing the checkout distribution", {
    skip: process.platform !== "win32" && "exclusive share modes are Windows-only",
}, async (t) => {
    const script = fileURLToPath(new URL("../scripts/test-build-watcher.mjs", import.meta.url));
    const realDist = path.join(process.cwd(), "extensions", "self-review", "dist");
    const realStyle = path.join(realDist, "web", "styles.css");
    const original = await readFile(realStyle);
    const version = await readFile(path.join(realDist, "version.json"));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [script], { env, signal: t.signal, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    let fixture: string | undefined;
    let lock: number | undefined;
    let lockError: unknown;
    const poll = setInterval(() => {
        if (!fixture || lock !== undefined) return;
        try {
            if (statSync(fixture).size === original.length + 1) {
                // UV_FS_O_EXLOCK denies all sharing, beyond the check's entire cleanup budget.
                lock = openSync(fixture, constants.O_RDONLY | 0x10000000);
                clearInterval(poll);
            }
        } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "EBUSY")) {
                lockError = error;
                child.kill();
            }
        }
    }, 10);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        fixture ??= /^Build watcher fixture: (.+)\r?\n/m.exec(output)?.[1]?.trim();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; });
    const exited = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
    });
    t.after(async () => {
        t.diagnostic(`${output}${errors}`);
        clearInterval(poll);
        if (child.exitCode === null && child.signalCode === null) child.kill();
        if (lock !== undefined) closeSync(lock);
        await exited;
        if (fixture) await rm(path.dirname(path.dirname(path.dirname(fixture))), { recursive: true, force: true });
    });
    const code = await exited;
    assert.ifError(lockError);
    assert.ok(lock !== undefined, `Fixture was not locked:\n${output}\n${errors}`);
    assert.notEqual(code, 0, "the held lock must make cleanup fail");
    assert.match(output, /Verified asset hot reload remains active/);
    assert.match(errors, /EBUSY|EPERM/);
    assert.deepEqual(await readFile(realStyle), original);
    assert.deepEqual(await readFile(path.join(realDist, "version.json")), version);
});
