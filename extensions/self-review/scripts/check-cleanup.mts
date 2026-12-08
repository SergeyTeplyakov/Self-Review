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
