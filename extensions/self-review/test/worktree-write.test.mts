import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeWorktreeFile } from "./worktree-write.mjs";

test("a working-tree save waits until a Git diff of the file stops mapping it", {
    skip: process.platform !== "win32" && "Only Windows refuses to truncate a mapped file.",
}, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "worktree-write-"));
    let diff: ChildProcess | undefined;
    t.after(async () => {
        if (diff && diff.exitCode === null && diff.signalCode === null) {
            const exited = once(diff, "exit");
            diff.kill();
            await exited;
        }
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const file = path.join(dir, "long.ts");
    await writeFile(path.join(dir, "empty.ts"), "");
    await writeFile(file, Array.from({ length: 100_000 }, (_, i) => `export const line${i + 1} = ${i + 1};\n`).join(""));
    // Git keeps both sides mapped while it writes their diff, so leaving its output undrained holds the mapping.
    const running = spawn("git", ["-c", "core.autocrlf=false", "diff", "--no-index", "--no-color", "--", "empty.ts", "long.ts"],
        { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    diff = running;
    await new Promise<void>((resolve, reject) => {
        running.once("error", reject);
        running.once("exit", (code) => reject(new Error(`git diff exited with ${code} before writing the diff`)));
        running.stdout?.once("data", () => {
            running.stdout?.pause();
            resolve();
        });
    });
    await assert.rejects(writeFile(file, "saved\n"), { code: "UNKNOWN", syscall: "open" },
        "an undrained diff keeps the file mapped");

    let saved = false;
    const saving = writeWorktreeFile(file, "saved\n").then(() => { saved = true; });
    await delay(200);
    assert.equal(saved, false, "the save waits while the diff maps the file");
    running.stdout?.resume();
    await saving;
    assert.equal(await readFile(file, "utf8"), "saved\n");
});
