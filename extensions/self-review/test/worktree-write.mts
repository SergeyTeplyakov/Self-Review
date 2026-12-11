import { writeFile } from "node:fs/promises";

const RETRY_MS = 25;
const RETRY_BUDGET_MS = 2_000;

// Git for Windows maps a working-tree file while it diffs it, and Windows refuses to truncate a mapped file
// (ERROR_USER_MAPPED_FILE), which libuv reports as UNKNOWN on open. A watcher-triggered capture can be diffing
// the file a test is saving, so the save waits for that diff to finish, as an editor's save would be retried.
export function isMappedFileError(err: unknown): boolean {
    if (process.platform !== "win32" || !(err instanceof Error)) return false;
    const { code, syscall } = err as NodeJS.ErrnoException;
    return code === "UNKNOWN" && syscall === "open";
}

export async function writeWorktreeFile(file: string, text: string): Promise<void> {
    const deadline = Date.now() + RETRY_BUDGET_MS;
    for (;;) {
        try {
            await writeFile(file, text);
            return;
        } catch (err) {
            if (!isMappedFileError(err) || Date.now() >= deadline) throw err;
            await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
    }
}
