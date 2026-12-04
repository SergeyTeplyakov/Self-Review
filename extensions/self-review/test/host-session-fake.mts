import type { AgentReviewHost } from "../src/lib/host-session.mjs";
import type { ReviewerTasks } from "../src/lib/host-session.mjs";
import type { SendOptions } from "../src/lib/delivery.mjs";
import type { ReviewerUsage } from "../types/review.js";
import type { ReviewMessageTools } from "../src/lib/host-session.mjs";
import type { UsageEvent } from "../src/lib/host-session.mjs";

export interface ScriptedHostOptions {
    owner?: string;
    id?: () => string | undefined;
    send?: (options: SendOptions) => Promise<string>;
    log?: AgentReviewHost["log"];
    isSessionBusy?: () => boolean;
    tasks?: () => ReviewerTasks;
    subscribeUsage?: (handler: (event: UsageEvent) => void) => () => void;
    withdrawQueued?: (messageId: string) => Promise<boolean>;
    wasKickoffConsumed?: (messageId: string) => Promise<boolean>;
    messageTools?: () => ReviewMessageTools;
    sessionUsage?: (sessionId: string) => Promise<ReviewerUsage>;
    sessionActivity?: (sessionId: string) => Promise<number[] | undefined>;
    sessionStopped?: (sessionId: string) => Promise<boolean>;
}

export function scriptedHost(options: ScriptedHostOptions = {}): AgentReviewHost {
    return {
        id: options.id ?? (() => options.owner ?? "session-a"),
        send: options.send ?? (async () => "transport"),
        log: options.log ?? (() => {}),
        isBusy: options.isSessionBusy ?? (() => false),
        ...(options.tasks ? { tasks: options.tasks } : {}),
        ...(options.subscribeUsage ? { subscribeUsage: options.subscribeUsage } : {}),
        ...(options.withdrawQueued ? { withdrawQueued: options.withdrawQueued } : {}),
        ...(options.wasKickoffConsumed ? { wasKickoffConsumed: options.wasKickoffConsumed } : {}),
        ...(options.messageTools ? { messageTools: options.messageTools } : {}),
        sessionUsage: options.sessionUsage ?? (async () => ({ status: "unavailable" })),
        sessionActivity: options.sessionActivity ?? (async () => undefined),
        sessionStopped: options.sessionStopped ?? (async () => false),
    };
}
