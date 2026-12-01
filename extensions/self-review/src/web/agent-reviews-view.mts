import type { AgentReviewRun, ConsensusVote, FindingEvidence, FindingMetadata, Review, ReviewThread } from "../../types/review.js";

// Run-level facts for the Agent reviews page: which runs are recorded, which findings each run owns, what consensus
// did not publish, its simplifications, its cost and duration. agent-run-view.mts builds the page from these.

export type AgentFinding = ReviewThread & { agentReview: FindingMetadata };

export const FINDING_SEVERITIES: Readonly<Record<string, string>> = { critical: "Critical", required: "Required", optional: "Optional", nit: "Nit", fyi: "FYI" };

export interface AgreementView extends ProposalView {
    key: string;
    votes: ConsensusVote[];
    reporters: string[];
    threadId: string | null;
}

/** A simplification keeps each reviewer's own wording: consensus can group several reviewers' proposals into one. */
export type ModelProposal = ProposalView & { model: string };

export interface SimplificationView extends AgreementView {
    contributions: ModelProposal[];
}

export interface ProposalView {
    title: string;
    body: string;
    location: string;
    evidence: FindingEvidence | null;
}

export interface RunCostView {
    label: string;
    amount: number | null;
    detail: string;
}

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
    /** Consensus groups that published no finding. */
    unpublished: AgreementView[];
    simplifications: SimplificationView[];
    ponytailOutcome: string | null;
    /** An older run's separate Ponytail report thread. Newer runs publish simplifications as findings. */
    report: ReviewThread | null;
    categoryLabel: string;
    durationMs: number | null;
    cost: RunCostView;
    /** Active findings, plus the report when it is active. */
    openCount: number;
    /** "2/5 active" over the findings and the report, or "0 findings" when the run published none. */
    countLabel: string;
}

export interface AgentReviewsView {
    /** Active agent findings and run reports in this scope, across all revisions. Replies and manual threads are not counted. */
    open: number;
    /** All agent findings and run reports in this scope, across all revisions. */
    total: number;
    /** Report threads shown under their run instead of in the Overview. */
    reportThreadIds: ReadonlySet<string>;
    /** The sidebar badge: "open/total", or "0" when there are no findings. */
    badge: string;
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

function proposal(thread: ReviewThread | undefined): ProposalView {
    const body = thread?.messages?.[0]?.body ?? "";
    const sentence = body.trim().split(/\r?\n|(?<=[.!?])\s+/, 1)[0] || "No description was saved.";
    const clause = sentence.indexOf(": ");
    const subject = clause >= 32 ? sentence.slice(0, clause) : sentence;
    const anchor = thread?.anchor;
    return {
        title: subject.length > 200 ? `${subject.slice(0, 200).replace(/\s+\S*$/, "")}…` : subject,
        body,
        location: anchor ? `${anchor.path}${anchor.startLine != null ? `:${anchor.startLine}` : ""}` : "",
        evidence: thread?.agentReview?.evidence ?? null,
    };
}

function ponytailOutcome(run: AgentReviewRun, simplifications: AgreementView[]): string | null {
    if (run.unifiedSimplification) return null; // Its simplifications are findings.
    const reports = run.results.flatMap((r) => r.ponytail ? [r.ponytail] : []);
    if (!reports.length && !simplifications.length && !run.ponytailThreadId && !run.skills?.some((s) => s.role === "ponytail")) return null;
    const published = simplifications.filter((s) => s.threadId !== null).length;
    if (published) return `${published} agreed simplification${published === 1 ? "" : "s"}`;
    if (run.ponytailThreadId) return "Overview published"; // Older overviews have no per-group votes.
    if (run.state === "stopping") return "Stopping";
    if (isActiveAgentRun(run) && run.results.length < run.models.length) return "Awaiting reports";
    if (!reports.some((r) => r.status === "used")) return reports.length ? "Unavailable" : "No report";
    if (run.consensus) return "No agreed simplifications";
    if (isActiveAgentRun(run)) return run.protocol === "consensus-v1" ? "Awaiting consensus" : "Awaiting publication";
    if (run.state === "completed" && run.protocol !== "consensus-v1") return "No simplifications published";
    return "Not finalized";
}

function consensusView(run: AgentReviewRun, findings: AgentFinding[]) {
    const entry = (key: string, content: ProposalView, reporters: string[], votes: ConsensusVote[], threadId: string | null): AgreementView => ({
        key, ...content, reporters, votes, threadId,
    });
    const unpublished: AgreementView[] = [];
    const simplifications: SimplificationView[] = [];
    for (const [index, group] of (run.consensus ?? []).entries()) {
        const source = group.sources[0];
        const result = source && run.results.find((r) => r.model === source.model);
        const reporters = [...new Set(group.sources.map((s) => s.model))];
        if (group.kind === "finding") {
            const candidate = result && result.candidates?.[source.index];
            if (findings.some((f) => f.threadId === candidate?.threadId)) continue;
            unpublished.push(entry(`group:${index}`, proposal(candidate), reporters, group.votes, null));
        } else if (group.kind === "ponytail") {
            const contributions = group.sources.flatMap(({ model, index: i }) => {
                const benefit = run.results.find((r) => r.model === model)?.ponytail?.benefits[i];
                return benefit ? [{ model, title: benefit.proposal, body: benefit.benefit, location: "", evidence: benefit.evidence ?? null }] : [];
            });
            const lead = contributions[0];
            const published = Boolean(run.ponytailThreadId) && run.models.length > 0
                && group.votes.length === run.models.length && group.votes.every((v) => v.decision === "agree");
            simplifications.push({ ...entry(`proposal:${index}`, {
                title: lead?.title ?? "Proposal text unavailable", body: lead?.body ?? "", location: "", evidence: lead?.evidence ?? null,
            }, reporters, group.votes, published ? run.ponytailThreadId! : null), contributions });
        }
    }
    return { unpublished, simplifications, ponytailOutcome: ponytailOutcome(run, simplifications) };
}

function categoryLabel(findings: AgentFinding[]): string {
    const counts = new Map<string, number>();
    for (const f of findings) counts.set(f.agentReview.category, (counts.get(f.agentReview.category) ?? 0) + 1);
    const names: Record<string, string> = { bug: "Bugs", simplification: "Simplifications", suggestion: "Suggestions", issue: "Issues (legacy)" };
    return [...new Set([...Object.keys(names), ...counts.keys()])].filter((k) => counts.get(k))
        .map((k) => `${names[k] ?? k}: ${counts.get(k)}`).join(" · ");
}

function runCost(run: AgentReviewRun): RunCostView {
    const sessions = run.transport === "sessions";
    const coordinators = sessions ? [run.sessions?.root, run.sessions?.consensus].flatMap((id) => id ? [run.sessionUsage?.[id]] : []) : [];
    const parts = [...run.models.map((model) => run.reviewerUsage?.[model]), ...coordinators];
    const usage = parts.flatMap((report) => report && report.status !== "unavailable" && report.totalNanoAiu !== undefined ? [report] : []);
    const complete = usage.length === parts.length && usage.every((r) => r.status === "complete") && !isActiveAgentRun(run);
    return {
        label: !usage.length ? "AI credits unavailable" : complete ? "Total AI credits" : "AI credits subtotal (partial)",
        amount: usage.length ? usage.reduce((sum, r) => sum + (r.totalNanoAiu ?? 0), 0) : null,
        detail: sessions ? "Root, reviewer, and consensus sub-sessions. Excludes this conversation and implementing fixes."
            : "Selected reviewers across review, discussion, and voting. Excludes the separate child discussion and implementing fixes.",
    };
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
    const runs = [...recorded].reverse().map((run): AgentRunView => {
        const own = byRun.get(run.runId) ?? [];
        const view = comments(own, hasDraftReply);
        const report = review.threads.find((t) => !isFinding(t) && (t.ponytailReport?.runId === run.runId
            || (run.ponytailThreadId !== undefined && t.threadId === run.ponytailThreadId))) ?? null;
        const total = own.length + (report ? 1 : 0);
        const openCount = view.open.length + (report?.status === "active" ? 1 : 0);
        return {
            run,
            findings: own,
            ...consensusView(run, own),
            report,
            categoryLabel: categoryLabel(own),
            durationMs: run.finishedAt && Number.isFinite(Date.parse(run.finishedAt) - Date.parse(run.createdAt))
                && Date.parse(run.finishedAt) >= Date.parse(run.createdAt) ? Date.parse(run.finishedAt) - Date.parse(run.createdAt) : null,
            cost: runCost(run),
            ...view,
            openCount,
            countLabel: total ? `${openCount}/${total} active` : "0 findings",
        };
    });
    const runIds = new Set(recorded.map((run) => run.runId));
    const orphaned = findings.filter((finding) => !runIds.has(finding.agentReview.runId));
    const reports = runs.flatMap((r) => r.report ? [r.report] : []);
    const open = [...findings, ...reports].filter((thread) => thread.status === "active").length;
    const total = findings.length + reports.length;
    return {
        open,
        total,
        reportThreadIds: new Set(reports.map((t) => t.threadId)),
        badge: total ? `${open}/${total}` : "0",
        unreviewedNotice: recorded.some((run) => run.revisionId === review.currentRevisionId) ? null
            : `No review has run on ${review.currentRevisionId ?? "this revision"}.`,
        runs,
        orphans: orphaned.length ? comments(orphaned, hasDraftReply) : null,
    };
}
