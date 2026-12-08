/**
 * Runs a check and then every cleanup step, even when the check or an earlier
 * step fails. A lone failure is rethrown unchanged; when several fail, the
 * check's own failure stays first.
 */
export async function runWithCleanup(check: () => Promise<void>, cleanup: (() => Promise<unknown>)[]) {
    const failures: unknown[] = [];
    const attempt = async (operation: () => Promise<unknown>) => {
        try {
            await operation();
        } catch (error) {
            failures.push(error);
        }
    };
    await attempt(check);
    const checkFailed = failures.length > 0;
    for (const step of cleanup) await attempt(step);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
        throw new AggregateError(failures, checkFailed ? "The check failed, and so did its cleanup." : "Cleanup failed.");
    }
}
