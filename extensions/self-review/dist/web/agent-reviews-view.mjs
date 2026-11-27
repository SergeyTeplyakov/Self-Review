const ACTIVE_RUN_STATES = new Set(["sending", "queued", "running", "stopping"]);
export const isActiveAgentRun = (run) => ACTIVE_RUN_STATES.has(run.state);
const isFinding = (thread) => Boolean(thread.agentReview);
function comments(findings, hasDraftReply) {
    const open = findings.filter((thread) => thread.status === "active");
    const closed = findings.filter((thread) => thread.status !== "active");
    return { open, closed, closedExpanded: closed.some((thread) => hasDraftReply(thread.threadId)) };
}
export function agentReviewsView(review, hasDraftReply) {
    const findings = review.threads.filter(isFinding);
    const byRun = new Map();
    for (const finding of findings) {
        const list = byRun.get(finding.agentReview.runId);
        if (list)
            list.push(finding);
        else
            byRun.set(finding.agentReview.runId, [finding]);
    }
    const recorded = review.agentReviews ?? [];
    const runs = [...recorded].reverse().map((run, index) => {
        const own = byRun.get(run.runId) ?? [];
        const view = comments(own, hasDraftReply);
        const older = run.revisionId !== review.currentRevisionId;
        return {
            run,
            findings: own,
            ...view,
            countLabel: own.length ? `${view.open.length}/${own.length} active` : "0 findings",
            revisionLabel: `${run.revisionId}${older ? " (older diff)" : ""}`,
            expanded: index === 0 || isActiveAgentRun(run) || view.open.length > 0 || view.closedExpanded,
        };
    });
    const runIds = new Set(recorded.map((run) => run.runId));
    const orphaned = findings.filter((finding) => !runIds.has(finding.agentReview.runId));
    const open = findings.filter((thread) => thread.status === "active").length;
    return {
        open,
        total: findings.length,
        badge: findings.length ? `${open}/${findings.length}` : "0",
        totalsLabel: findings.length ? `${open}/${findings.length} active` : "none yet",
        unreviewedNotice: recorded.some((run) => run.revisionId === review.currentRevisionId) ? null
            : `No review has run on ${review.currentRevisionId ?? "this revision"}.`,
        runs,
        orphans: orphaned.length ? comments(orphaned, hasDraftReply) : null,
    };
}
