import { readFile, writeFile } from "node:fs/promises";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Restores a file's content, retrying while another process such as a sync
 * client, scanner, or indexer briefly holds it. Every error is retried until
 * the timeout because the code depends on the holder: a sharing violation is
 * EBUSY, and an unmapped Windows error is UNKNOWN.
 */
export async function restoreFile(file: string, content: Buffer, { timeoutMs = 30_000, retryDelayMs = 100 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            if (!(await readFile(file)).equals(content)) await writeFile(file, content);
            return;
        } catch (error) {
            if (Date.now() >= deadline) throw error;
            await sleep(retryDelayMs);
        }
    }
}

/**
 * Runs a check and then every cleanup step, even when the check or an earlier
 * step fails. A lone failure is rethrown unchanged; when several fail, the
 * check's own failure stays first.
 */
export async function runWithCleanup(check: () => Promise<void>, cleanup: (() => Promise<unknown>)[]) {
    const failures: unknown[] = [];
    try {
        await check();
    } catch (error) {
        failures.push(error);
    }
    const checkFailed = failures.length > 0;
    for (const step of cleanup) {
        try {
            await step();
        } catch (error) {
            failures.push(error);
        }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
        throw new AggregateError(failures, checkFailed ? "The check failed, and so did its cleanup." : "Cleanup failed.");
    }
}
