import type { CopilotSession, SessionEventPayload } from "@github/copilot-sdk";
import type { Log } from "../../types/contracts.js";
import type { ReviewerUsage } from "../../types/review.js";
import { readSessionActivity, readSessionStopped, readSessionUsage, sessionEventsFile } from "./session-usage.mjs";
import type { SendOptions } from "./delivery.mjs";

type Tasks = CopilotSession["rpc"]["tasks"];
export type ReviewerTasks = Pick<Tasks, "startAgent" | "cancel" | "sendMessage" | "list">;
export type ReviewMessageTools = Pick<CopilotSession["rpc"]["tools"], "execute">;
export type UsageEvent = SessionEventPayload<"assistant.usage">;

export interface AgentReviewHost {
    id(): string | undefined;
    send(options: SendOptions): Promise<string>;
    log: Log;
    isBusy(): boolean;
    tasks?: () => ReviewerTasks;
    subscribeUsage?: (handler: (event: UsageEvent) => void) => () => void;
    withdrawQueued?: (messageId: string) => Promise<boolean>;
    wasKickoffConsumed?: (messageId: string) => Promise<boolean>;
    messageTools?: () => ReviewMessageTools;
    sessionUsage(sessionId: string): Promise<ReviewerUsage>;
    sessionActivity(sessionId: string): Promise<number[] | undefined>;
    sessionStopped(sessionId: string): Promise<boolean>;
}

export function createHostSession({ session, isBusy, log }: {
    session: () => CopilotSession | undefined;
    isBusy: () => boolean;
    log: Log;
}): AgentReviewHost {
    const requireSession = () => {
        const current = session();
        if (!current) throw new Error("Self Review session is not ready.");
        return current;
    };
    return {
        id: () => session()?.sessionId,
        send: options => requireSession().send(options),
        log,
        isBusy,
        tasks: () => requireSession().rpc.tasks,
        subscribeUsage: handler => requireSession().on("assistant.usage", handler),
        messageTools: () => {
            const tools = requireSession().rpc.tools;
            if (!tools?.execute) throw new Error("This host does not support stop-aware reviewer message dispatch.");
            return tools;
        },
        withdrawQueued: async messageId => {
            const current = requireSession();
            const queue = current.rpc.queue;
            const item = (await queue.pendingItems()).items.find(entry => entry.messageId === messageId);
            return item ? (await queue.removeAt({ id: item.id })).removed : false;
        },
        wasKickoffConsumed: async messageId => (await requireSession().getEvents())
            .some(event => event.type === "user.message" && event.data.messageId === messageId),
        sessionUsage: id => readSessionUsage(sessionEventsFile(id)),
        sessionActivity: id => readSessionActivity(sessionEventsFile(id)),
        sessionStopped: id => readSessionStopped(sessionEventsFile(id)),
    };
}
