// Reads the AI-credit usage the host records in a session's own event log, so review sub-sessions
// can be costed whether or not they load this extension.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
export function sessionStateRoot() {
    return path.join(os.homedir(), ".copilot", "session-state");
}
export function sessionEventsFile(sessionId, root = sessionStateRoot()) {
    if (!SESSION_ID.test(sessionId))
        throw new Error(`Invalid session ID: ${sessionId}`);
    return path.join(root, sessionId, "events.jsonl");
}
// Each record is counted once by its usage ID. A record without a complete, numeric AI-credit total
// makes the result partial; a missing log or one without records is unavailable.
export async function readSessionUsage(file) {
    const seen = new Set();
    let records = 0;
    let total = 0;
    let complete = true;
    try {
        const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
        for await (const line of lines) {
            if (!line.includes('"session.usage_record"'))
                continue;
            let event;
            try {
                event = JSON.parse(line);
            }
            catch {
                complete = false;
                continue;
            }
            const usage = usageOf(event);
            if (!usage)
                continue;
            const id = usage.accounting?.usageId;
            if (typeof id === "string") {
                if (seen.has(id))
                    continue;
                seen.add(id);
            }
            records++;
            const nano = usage.copilotUsage?.totalNanoAiu;
            if (typeof nano === "number" && Number.isFinite(nano) && nano >= 0)
                total += nano;
            else
                complete = false;
            if (usage.aiCreditsStatus !== "complete")
                complete = false;
        }
    }
    catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
            return { status: "unavailable" };
        throw error;
    }
    return records ? { totalNanoAiu: total, status: complete ? "complete" : "partial" } : { status: "unavailable" };
}
function usageOf(event) {
    if (!event || typeof event !== "object" || event.type !== "session.usage_record")
        return null;
    const usage = event.data?.usage;
    return usage && typeof usage === "object" ? usage : null;
}
