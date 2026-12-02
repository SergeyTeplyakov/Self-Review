// Reads what the host records in a session's own event log (AI-credit usage, working time, and whether its
// process has shut down), so review sub-sessions can be costed, timed and verified whether or not they load this extension.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import type { ReviewerUsage } from "./agent-review.mjs";
import { isRecord } from "../web/contracts.mjs";

export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

export function sessionStateRoot() {
    return path.join(os.homedir(), ".copilot", "session-state");
}

export function sessionEventsFile(sessionId: string, root = sessionStateRoot()) {
    if (!SESSION_ID.test(sessionId)) throw new Error(`Invalid session ID: ${sessionId}`);
    return path.join(root, sessionId, "events.jsonl");
}

// Each record is counted once by its usage ID. A record without a complete, numeric AI-credit total
// makes the result partial; a missing log, or one without any numeric amount, is unavailable.
export async function readSessionUsage(file: string): Promise<ReviewerUsage> {
    const seen = new Set<string>();
    let amounts = 0;
    let total = 0;
    let complete = true;
    try {
        const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
        for await (const line of lines) {
            if (!line.includes('"session.usage_record"')) continue;
            let event: unknown;
            try {
                event = JSON.parse(line);
            } catch {
                complete = false;
                continue;
            }
            const usage = usageOf(event);
            if (!usage) continue;
            const id = usage.accounting?.usageId;
            if (typeof id === "string") {
                if (seen.has(id)) continue;
                seen.add(id);
            }
            const nano = usage.copilotUsage?.totalNanoAiu;
            if (typeof nano === "number" && Number.isFinite(nano) && nano >= 0) {
                total += nano;
                amounts++;
            } else {
                complete = false;
            }
            if (usage.aiCreditsStatus !== "complete") complete = false;
        }
    } catch (error) {
        if (missing(error)) return { status: "unavailable" };
        throw error;
    }
    return amounts ? { totalNanoAiu: total, status: complete ? "complete" : "partial" } : { status: "unavailable" };
}

// Working time per message the session received: from the message to its last assistant or tool event
// before the next message. Idle time between messages is not counted; a missing log is unknown.
export async function readSessionActivity(file: string): Promise<number[] | undefined> {
    const requests: number[] = [];
    let start: number | undefined;
    let end: number | undefined;
    const close = () => { if (start !== undefined) requests.push(Math.max(0, (end ?? start) - start)); };
    try {
        const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
        for await (const line of lines) {
            if (!line.includes('"user.message"') && !line.includes('"assistant.') && !line.includes('"tool.')) continue;
            let event: { type?: unknown; timestamp?: unknown };
            try { event = JSON.parse(line) as typeof event; }
            catch { continue; }
            const time = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
            if (typeof event.type !== "string" || !Number.isFinite(time)) continue;
            if (event.type === "user.message") {
                close();
                start = time;
                end = undefined;
            } else if (start !== undefined && /^(assistant|tool)\./.test(event.type)) {
                end = Math.max(end ?? time, time);
            }
        }
    } catch (error) {
        if (missing(error)) return undefined;
        throw error;
    }
    close();
    return requests;
}

// Events that show the session's process is running, or was started or resumed after an earlier shutdown.
const ACTIVITY_EVENTS = new Set(["session.start", "session.resume", "user.message", "assistant.turn_start", "tool.execution_start"]);

// The host appends session.shutdown when a session's process ends, for example when it is archived.
// Incomplete or malformed records invalidate earlier shutdown evidence; a missing log proves nothing.
export async function readSessionStopped(file: string): Promise<boolean> {
    let stopped = false;
    try {
        const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
        for await (const line of lines) {
            let event: unknown;
            try { event = JSON.parse(line); }
            catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                stopped = false;
                continue;
            }
            if (!isRecord(event) || typeof event.type !== "string") {
                stopped = false;
                continue;
            }
            if (event.type === "session.shutdown") stopped = true;
            else if (ACTIVITY_EVENTS.has(event.type)) stopped = false;
        }
    } catch (error) {
        if (missing(error)) return false;
        throw error;
    }
    return stopped;
}

function missing(error: unknown) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

interface UsageRecord {
    accounting?: { usageId?: unknown };
    aiCreditsStatus?: unknown;
    copilotUsage?: { totalNanoAiu?: unknown };
}

function usageOf(event: unknown): UsageRecord | null {
    if (!event || typeof event !== "object" || (event as { type?: unknown }).type !== "session.usage_record") return null;
    const usage = (event as { data?: { usage?: unknown } }).data?.usage;
    return usage && typeof usage === "object" ? usage as UsageRecord : null;
}
