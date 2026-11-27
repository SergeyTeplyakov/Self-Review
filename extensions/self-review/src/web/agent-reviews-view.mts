import type { AgentReviewRun, FindingMetadata, Review, ReviewThread } from "../../types/review.js";

// View model for the Agent reviews page: which runs it lists, which comments each run owns, the counts, and what
// starts expanded. Rendering reads these fields and decides none of them.

export type AgentFinding = ReviewThread & { agentReview: FindingMetadata };

export interface AgentCommentsView {
    /** Active findings, shown first. */
    open: AgentFinding[];
    /** Resolved, won't-fix and closed findings, folded below the open ones. */
    closed: AgentFinding[];
    /** The closed fold starts expanded because it holds an unposted reply. */
    closedExpanded: boolean;
}

export interface AgentRunView extends AgentCommentsView {
    run: AgentReviewRun;
    /** Every finding the run published. */
    findings: AgentFinding[];
    /** "2/5 active", or "0 findings" when the run published none. */
    countLabel: string;
    /** The revision the run reviewed, marked when it is not the current one. */
    revisionLabel: string;
    /** The run starts expanded: it is the newest or still active, has open findings, or holds an unposted reply. */
    expanded: boolean;
}

export interface AgentReviewsView {
    /** Active agent findings in this scope, across all revisions. Replies and manual threads are not findings. */
    open: number;
    /** All agent findings in this scope, across all revisions. */
    total: number;
    /** The sidebar badge: "open/total", or "0" when there are no findings. */
    badge: string;
    /** The page's totals: "3/14 active", or "none yet" when there are no findings. */
    totalsLabel: string;
    /** Set when no run reviewed the current revision. */
    unreviewedNotice: string | null;
    /** Newest first. */
    runs: AgentRunView[];
    /** Findings whose run is no longer recorded; null when there are none. */
    orphans: AgentCommentsView | null;
}

const ACTIVE_RUN_STATES: ReadonlySet<AgentReviewRun["state"]> = new Set(["sending", "queued", "running", "stopping"]);

export const isActiveAgentRun = (run: AgentReviewRun): boolean => ACTIVE_RUN_STATES.has(run.state);

const isFinding = (thread: ReviewThread): thread is AgentFinding => Boolean(thread.agentReview);

function comments(findings: AgentFinding[], hasDraftReply: (threadId: string) => boolean): AgentCommentsView {
    const open = findings.filter((thread) => thread.status === "active");
    const closed = findings.filter((thread) => thread.status !== "active");
    return { open, closed, closedExpanded: closed.some((thread) => hasDraftReply(thread.threadId)) };
}

export function agentReviewsView(review: Review, hasDraftReply: (threadId: string) => boolean): AgentReviewsView {
    const findings = review.threads.filter(isFinding);
    const byRun = new Map<string, AgentFinding[]>();
    for (const finding of findings) {
        const list = byRun.get(finding.agentReview.runId);
        if (list) list.push(finding);
        else byRun.set(finding.agentReview.runId, [finding]);
    }
    const recorded = review.agentReviews ?? [];
    const runs = [...recorded].reverse().map((run, index): AgentRunView => {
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
