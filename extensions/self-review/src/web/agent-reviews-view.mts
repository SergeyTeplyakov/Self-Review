import type { AgentReviewRun, ConsensusVote, FindingEvidence, FindingMetadata, Review, ReviewMessage, ReviewThread } from "../../types/review.js";
import { ACTIVE_RUN_STATES, isAddressedOutcome } from "./contracts.mjs";
import { discussionCountView } from "./thread-view.mjs";

// Run-level facts for the Agent reviews page: which runs are recorded, which findings each run owns, what consensus
// did not publish, its simplifications, its cost and duration. agent-run-view.mts builds the page from these.

export type AgentFinding = ReviewThread & { agentReview: FindingMetadata };

export const FINDING_SEVERITIES: Readonly<Record<string, string>> = { critical: "Critical", required: "Required", optional: "Optional", nit: "Nit", fyi: "FYI" };

export type FindingApprovalState = "approved" | "addressed" | "closed" | "outdated" | "blocked" | "ready" | "revalidate";

export interface FindingApproval {
    state: FindingApprovalState;
    /** Why the finding is in this state; for a ready finding, what Approve does. */
    reason: string;
}

export function findingResolution(thread: Pick<ReviewThread, "messages" | "agentReview">): ReviewMessage | null {
    const after = thread.agentReview?.reopenedAfterMessageId;
    const messages = after ? thread.messages.slice(thread.messages.findIndex(m => m.messageId === after) + 1) : thread.messages;
    if (messages.some(m => m.author === "user" && m.delivery && !["replied", "draft"].includes(m.delivery.state))) return null;
    const report = [...messages].reverse().find((m) => m.author === "agent" && m.outcome && m.outcome !== "answered");
    return report && isAddressedOutcome(report.outcome) && report.verification?.trim() ? report : null;
}

function findingNeedsWork(thread: AgentFinding, currentRevisionId: string | null, superseded: boolean): boolean {
    if (thread.status !== "active") return false;
    const approval = findingApproval(thread, currentRevisionId).state;
    if (approval === "approved") return true; // An accepted fix survives edits and later runs.
    const finding = thread.agentReview;
    if (approval === "addressed" || superseded || thread.location?.state === "outdated"
        || finding.triage?.decision === "skip" || finding.usefulness === "not-useful") return false;
    return finding.triage?.decision === "ask" || approval === "ready" || approval === "revalidate";
}

// Why a finding cannot be approved for its own sake; "" means nothing about the finding itself blocks it.
function findingBlocker(finding: FindingMetadata): string {
    if (finding.assessment !== "confirmed") return "Only confirmed findings can be approved; discuss the assessment or run a fresh review.";
    if (!Object.hasOwn(FINDING_SEVERITIES, finding.severity) || finding.severity === "fyi") return "This finding is not an actionable suggestion; use Discuss.";
    const fields: Array<keyof FindingEvidence> = ["source", "baseline", "validation"];
    if (fields.some((key) => typeof finding.evidence?.[key] !== "string" || !finding.evidence[key]?.trim())) {
        return "Evidence is missing; run a fresh review or use Discuss.";
    }
    if (finding.contributions?.some((item) => item.assessment !== undefined && item.assessment !== "confirmed")) {
        return "A reviewer did not confirm this finding; discuss the assessment.";
    }
    const votedSeverities = finding.votes?.flatMap((vote) => vote.severity !== undefined ? [vote.severity] : []) ?? [];
    if (votedSeverities.some((severity) => !Object.hasOwn(FINDING_SEVERITIES, severity) || severity === "fyi")) {
        return "A reviewer voted this finding FYI or non-actionable; use Discuss.";
    }
    // Final severity votes supersede the reviewers' initial severities.
    if (!votedSeverities.length && finding.contributions?.some((item) => item.severity !== undefined
        && (!Object.hasOwn(FINDING_SEVERITIES, item.severity) || item.severity === "fyi"))) {
        return "A reviewer marked this finding FYI or non-actionable; use Discuss.";
    }
    if (finding.contributions?.some((item) => fields.some((key) =>
        typeof item.evidence?.[key] !== "string" || !item.evidence[key]?.trim()))) {
        return "Reviewer evidence is missing; run a fresh review or use Discuss.";
    }
    return "";
}

/** The one answer to "can this finding be approved now, and if not, why". Buttons, finding rows and the next-step banner all read it. */
export function findingApproval(thread: Pick<ReviewThread, "status" | "agentReview" | "messages">, currentRevisionId: string | null | undefined): FindingApproval {
    const finding = thread.agentReview;
    if (!finding) return { state: "blocked", reason: "This is not an agent finding." };
    if (findingResolution(thread)) return { state: "addressed", reason: "The agent reported addressing this finding. Inspect its evidence or continue the discussion." };
    if (finding.approvalMessageId) return { state: "approved", reason: "Approved and sent to the coding agent." };
    if (thread.status !== "active") return { state: "closed", reason: "This thread is no longer active; reactivate it to approve." };
    const blocker = findingBlocker(finding);
    if (blocker) return { state: "blocked", reason: blocker };
    if (!currentRevisionId) return { state: "outdated", reason: "The current revision is unavailable. Refresh before approving this finding." };
    if (finding.revisionId !== currentRevisionId) {
        if (finding.fileCheck?.revisionId === currentRevisionId && finding.fileCheck.unchanged === true) {
            return { state: "ready", reason: `The reviewed files are unchanged since ${finding.revisionId}. Send this suggestion to the coding agent; it will check the current context before editing.` };
        }
        return { state: "revalidate", reason: `Reviewed on ${finding.revisionId}; current code is ${currentRevisionId}. Recheck this finding against current code before fixing it, without rerunning the full review.` };
    }
    return { state: "ready", reason: "Send this suggestion to the coding agent for implementation" };
}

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
    codeChanged: boolean;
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
    /** Findings still to address; open discussion after a reported fix or recheck does not count. */
    openCount: number;
    /** Active/total discussions, counting each published finding once. */
    countLabel: string;
    countTitle: string;
}

export interface AgentReviewsView {
    /** Findings that still require action in the current review, including previously approved work. */
    outstanding: ReadonlySet<string>;
    /** All agent findings in this scope, across all revisions. */
    total: number;
    /** Report threads shown under their run instead of in the Overview. */
    reportThreadIds: ReadonlySet<string>;
    /** Newest first. */
    runs: AgentRunView[];
    /** Findings whose run is no longer recorded; null when there are none. */
    orphans: AgentCommentsView | null;
}

export const isActiveAgentRun = (run: AgentReviewRun): boolean => ACTIVE_RUN_STATES.includes(run.state);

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
    // A failed or still-running replacement is not a new verdict on the previous findings.
    const latestCompleted = recorded.map(run => run.state).lastIndexOf("completed");
    const currentRuns = new Set(recorded.slice(Math.max(0, latestCompleted)).map(run => run.runId));
    const outstanding = new Set(findings.filter(thread => findingNeedsWork(thread, review.currentRevisionId,
        latestCompleted >= 0 && !currentRuns.has(thread.agentReview.runId))).map(thread => thread.threadId));
    const runs = [...recorded].reverse().map((run): AgentRunView => {
        const own = byRun.get(run.runId) ?? [];
        const view = comments(own, hasDraftReply);
        const report = review.threads.find((t) => !isFinding(t) && (t.ponytailReport?.runId === run.runId
            || (run.ponytailThreadId !== undefined && t.threadId === run.ponytailThreadId))) ?? null;
        const total = own.length;
        const openCount = own.filter(thread => outstanding.has(thread.threadId)).length;
        const count = discussionCountView({ total, toAddress: openCount });
        return {
            run,
            codeChanged: !isActiveAgentRun(run) && review.currentRevisionId !== null && run.revisionId !== review.currentRevisionId,
            findings: own,
            ...consensusView(run, own),
            report,
            categoryLabel: categoryLabel(own),
            durationMs: run.finishedAt && Number.isFinite(Date.parse(run.finishedAt) - Date.parse(run.createdAt))
                && Date.parse(run.finishedAt) >= Date.parse(run.createdAt) ? Date.parse(run.finishedAt) - Date.parse(run.createdAt) : null,
            cost: runCost(run),
            ...view,
            openCount,
            countLabel: count.label,
            countTitle: count.title,
        };
    });
    const runIds = new Set(recorded.map((run) => run.runId));
    const orphaned = findings.filter((finding) => !runIds.has(finding.agentReview.runId));
    const reports = runs.flatMap((r) => r.report ? [r.report] : []);
    return {
        outstanding,
        total: findings.length,
        reportThreadIds: new Set(reports.map((t) => t.threadId)),
        runs,
        orphans: orphaned.length ? comments(orphaned, hasDraftReply) : null,
    };
}
