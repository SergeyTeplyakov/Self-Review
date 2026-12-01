import type { AgentReviewRun, ConsensusVote, FindingEvidence, FindingMetadata, Review, ReviewThread } from "../../types/review.js";

// View model for the Agent reviews page: which runs it lists, which comments each run owns, the counts, and what
// starts expanded. Rendering reads these fields and decides none of them.

export type AgentFinding = ReviewThread & { agentReview: FindingMetadata };

export const FINDING_SEVERITIES: Readonly<Record<string, string>> = { critical: "Critical", required: "Required", optional: "Optional", nit: "Nit", fyi: "FYI" };

export interface AgreementView extends ProposalView {
    key: string;
    label: string;
    votes: ConsensusVote[];
    reporters: string[];
    threadId: string | null;
}

export interface ProposalView {
    title: string;
    body: string;
    location: string;
    evidence: FindingEvidence | null;
    severity?: string;
}

export interface ReviewerView {
    model: string;
    proposalLabel: string | null;
    proposals: ProposalView[];
    proposalsNotice: string | null;
    simplifications: NonNullable<AgentReviewRun["results"][number]["ponytail"]> | null;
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
    publishedGroups: { severity: string; label: string; entries: AgreementView[] }[];
    unpublished: AgreementView[];
    simplifications: AgreementView[];
    ponytailOutcome: string | null;
    consensusLabel: string;
    consensusNotice: string | null;
    reviewers: ReviewerView[];
    categoryLabel: string;
    quality: { label: string; detail: string } | null;
    durationMs: number | null;
    cost: RunCostView;
    decisionsExpanded: boolean;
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
        severity: thread?.agentReview?.severity,
    };
}

function ponytailOutcome(run: AgentReviewRun, simplifications: AgreementView[]): string | null {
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
        label: votes.length ? `${votes.filter((vote) => vote.decision === "agree").length}/${run.models.length} agreed` : "No votes recorded",
    });
    const agreements = findings.map((thread) => entry(thread.threadId, proposal(thread),
        [...new Set(thread.agentReview.contributions?.map((c) => c.model) ?? [thread.agentReview.model])],
        thread.agentReview.votes ?? [], thread.threadId));
    const publishedGroups = [...Object.keys(FINDING_SEVERITIES), "unreported"].flatMap((severity) => {
        const entries = agreements.filter((a) => (a.severity && Object.hasOwn(FINDING_SEVERITIES, a.severity) ? a.severity : "unreported") === severity);
        return entries.length ? [{ severity, label: FINDING_SEVERITIES[severity] ?? "Severity not reported", entries }] : [];
    });
    const unpublished: AgreementView[] = [];
    const simplifications: AgreementView[] = [];
    for (const [index, group] of (run.consensus ?? []).entries()) {
        const source = group.sources[0];
        const result = source && run.results.find((r) => r.model === source.model);
        const reporters = [...new Set(group.sources.map((s) => s.model))];
        if (group.kind === "finding") {
            const candidate = result && result.candidates?.[source.index];
            if (agreements.some((a) => a.threadId === candidate?.threadId)) continue;
            unpublished.push(entry(`group:${index}`, proposal(candidate), reporters, group.votes, null));
        } else if (group.kind === "ponytail") {
            const benefit = result && result.ponytail?.benefits[source.index];
            const published = Boolean(run.ponytailThreadId) && run.models.length > 0
                && group.votes.length === run.models.length && group.votes.every((v) => v.decision === "agree");
            simplifications.push(entry(`proposal:${index}`, {
                title: benefit?.proposal ?? "Proposal text unavailable", body: benefit?.benefit ?? "", location: "", evidence: benefit?.evidence ?? null,
            }, reporters, group.votes, published ? run.ponytailThreadId! : null));
        }
    }
    return {
        publishedGroups, unpublished, simplifications,
        ponytailOutcome: ponytailOutcome(run, simplifications),
        consensusLabel: run.consensus
            ? `${agreements.length} published · ${unpublished.length} not published`
            : agreements.length ? `${agreements.length} published` : "",
        consensusNotice: run.consensus ? null : isActiveAgentRun(run)
            ? "Waiting for discussion and voting to finish."
            : "No consensus record was saved for this run.",
    };
}

function reviewerView(run: AgentReviewRun, model: string, findings: AgentFinding[]): ReviewerView {
    const result = run.results.find((r) => r.model === model);
    const candidates = result?.candidates;
    const direct = result && run.protocol !== "consensus-v1"
        ? findings.filter((f) => result.threadIds.includes(f.threadId)) : [];
    return {
        model,
        proposalLabel: !result || result.state === "failed" || result.error ? null
            : candidates ? `${candidates.length} proposed`
                : run.protocol === "consensus-v1" ? "Report saved · original proposals unavailable"
                    : `${result.threadIds.length} published`,
        proposals: (candidates ?? direct).map(proposal),
        proposalsNotice: !result ? "No report has been saved yet."
            : !candidates && run.protocol === "consensus-v1" ? "The original candidate findings were not saved for this older run." : null,
        simplifications: result?.ponytail ?? null,
    };
}

function categoryLabel(findings: AgentFinding[]): string {
    const counts = new Map<string, number>();
    for (const f of findings) counts.set(f.agentReview.category, (counts.get(f.agentReview.category) ?? 0) + 1);
    const names: Record<string, string> = { bug: "Bugs", simplification: "Simplifications", suggestion: "Suggestions", issue: "Issues (legacy)" };
    return [...new Set([...Object.keys(names), ...counts.keys()])].filter((k) => counts.get(k))
        .map((k) => `${names[k] ?? k}: ${counts.get(k)}`).join(" · ");
}

function quality(run: AgentReviewRun, findings: AgentFinding[]): AgentRunView["quality"] {
    if (run.state !== "completed") return null;
    const ratings = findings.map(({ agentReview: f }) => f.usefulness
        ?? (f.triage?.decision === "fix" ? "useful" : f.triage?.decision === "skip" ? "not-useful" : undefined));
    const useful = ratings.filter((r) => r === "useful").length;
    const notUseful = ratings.filter((r) => r === "not-useful").length;
    const rated = useful + notUseful;
    return {
        label: rated ? `${useful}/${rated} rated useful` : findings.length ? "Not rated" : "No published findings",
        detail: `${useful} useful · ${notUseful} not useful · ${findings.length - rated} not rated. Uses fix/skip assessments until you vote; your vote takes precedence. Reviewer agreement is shown under Consensus.`,
    };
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
    const runs = [...recorded].reverse().map((run, index): AgentRunView => {
        const own = byRun.get(run.runId) ?? [];
        const view = comments(own, hasDraftReply);
        const older = run.revisionId !== review.currentRevisionId;
        return {
            run,
            findings: own,
            ...consensusView(run, own),
            reviewers: run.models.map((model) => reviewerView(run, model, own)),
            categoryLabel: categoryLabel(own),
            quality: quality(run, own),
            durationMs: run.finishedAt && Number.isFinite(Date.parse(run.finishedAt) - Date.parse(run.createdAt))
                && Date.parse(run.finishedAt) >= Date.parse(run.createdAt) ? Date.parse(run.finishedAt) - Date.parse(run.createdAt) : null,
            cost: runCost(run),
            decisionsExpanded: view.open.length > 0 || view.closedExpanded,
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
