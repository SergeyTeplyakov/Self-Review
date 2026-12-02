import type { ReviewThread } from "../../types/review.js";

function manualThreadNeedsWork(thread: ReviewThread): boolean {
    if (thread.status !== "active" || thread.ponytailReport) return false;
    if (thread.messages.some(m => m.author === "user" && m.delivery && m.delivery.state !== "replied")) return true;
    if (thread.location?.state === "outdated") return false;
    const last = thread.messages.at(-1);
    return last?.author === "user" && last.delivery?.state !== "replied"
        || last?.outcome === "needs-input" || last?.outcome === "blocked";
}

export interface DiscussionCounts {
    total: number;
    toAddress: number;
}

export function discussionCountView({ total, toAddress }: DiscussionCounts) {
    return {
        label: `${toAddress}/${total} discussion${total === 1 ? "" : "s"}`,
        title: `${toAddress} active / ${total} total discussions. Active means work still requiring action. Each thread counts once, not once per reply or reviewer.`,
    };
}

export function sumDiscussionCounts(counts: Iterable<DiscussionCounts | undefined>): DiscussionCounts {
    const result = { total: 0, toAddress: 0 };
    for (const count of counts) {
        result.total += count?.total ?? 0;
        result.toAddress += count?.toAddress ?? 0;
    }
    return result;
}

export function sidebarCounts(threads: ReviewThread[], outstanding: ReadonlySet<string>, reports: ReadonlySet<string>, isPlaced: (thread: ReviewThread) => boolean) {
    const files = new Map<string, DiscussionCounts>();
    const overview = { total: 0, toAddress: 0 };
    for (const thread of threads) {
        if (reports.has(thread.threadId) || thread.ponytailReport) continue;
        const toAddress = Number(thread.agentReview ? outstanding.has(thread.threadId) : manualThreadNeedsWork(thread));
        if (thread.kind === "overview" || !isPlaced(thread)) {
            overview.total++;
            overview.toAddress += toAddress;
        }
        const path = thread.location?.path ?? thread.anchor?.path;
        if (thread.kind !== "overview" && path) {
            const count = files.get(path) ?? { total: 0, toAddress: 0 };
            count.total++;
            count.toAddress += toAddress;
            files.set(path, count);
        }
    }
    return { overview, files };
}

export function threadView(thread: ReviewThread, hasDraftReply: boolean) {
    const changed = thread.location?.state === "outdated";
    return {
        defaultCollapsed: (thread.status !== "active" || (changed && !thread.agentReview)) && !hasDraftReply,
        anchorChange: changed ? {
            label: thread.agentReview ? "Original code changed" : "Outdated",
            note: thread.agentReview
                ? "The commented code changed or was removed; this does not establish whether the finding still applies"
                : "The commented code changed or was removed",
        } : null,
    };
}
