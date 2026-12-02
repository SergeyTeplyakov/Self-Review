function manualThreadNeedsWork(thread) {
    if (thread.status !== "active" || thread.ponytailReport)
        return false;
    if (thread.messages.some(m => m.author === "user" && m.delivery && m.delivery.state !== "replied"))
        return true;
    if (thread.location?.state === "outdated")
        return false;
    const last = thread.messages.at(-1);
    return last?.author === "user" && last.delivery?.state !== "replied"
        || last?.outcome === "needs-input" || last?.outcome === "blocked";
}
export function discussionCountView({ total, toAddress }) {
    return {
        label: `${toAddress}/${total} discussion${total === 1 ? "" : "s"}`,
        title: `${toAddress} active / ${total} total discussions. Active means work still requiring action. Each thread counts once, not once per reply or reviewer.`,
    };
}
export function sumDiscussionCounts(counts) {
    const result = { total: 0, toAddress: 0 };
    for (const count of counts) {
        result.total += count?.total ?? 0;
        result.toAddress += count?.toAddress ?? 0;
    }
    return result;
}
export function sidebarCounts(threads, outstanding, reports, isPlaced) {
    const files = new Map();
    const overview = { total: 0, toAddress: 0 };
    for (const thread of threads) {
        if (reports.has(thread.threadId) || thread.ponytailReport)
            continue;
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
export function threadView(thread, hasDraftReply) {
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
