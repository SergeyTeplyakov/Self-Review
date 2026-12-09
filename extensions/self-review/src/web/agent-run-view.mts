// View model for the Agent reviews page: one selected run summarized as a header, a per-model table, findings grouped
// by merge priority, simplifications and a review log. Rendering reads these fields and decides none of them.
import type { AgentReviewRun, Criticality, LineEstimate, Review, ReviewMessage, ReviewThread } from "../../types/review.js";
import type { FindingTriage, TriageMode } from "../../types/contracts.js";
import type { AgentFinding, AgentReviewsView, ModelProposal } from "./agent-reviews-view.mjs";
import { agentReviewsView, FINDING_SEVERITIES, findingApproval, findingResolution, isActiveAgentRun } from "./agent-reviews-view.mjs";
import type { FindingApproval } from "./agent-reviews-view.mjs";
import { CRITICALITY_LEVELS, lineSavings, discussesFindings } from "./contracts.mjs";
import { markdownLead } from "./markdown-inline.mjs";

export const FIX_POLICY_LABELS: Record<TriageMode, string> = {
    auto: "Apply all eligible findings",
    required: "Apply Required and Critical findings only",
    ask: "None — discuss findings, approve fixes manually",
    off: "Read-only review; no triage or fixes",
};

export const CRITICALITY_LABELS: Record<Criticality, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
// Unrated findings sort after every rated level.
const criticalityRank = (level: Criticality | null) => level ? CRITICALITY_LEVELS.indexOf(level) : CRITICALITY_LEVELS.length;

export type AgentRunFilter = "all" | "open" | "reported";
export const isAgentRunFilter = (value: unknown): value is AgentRunFilter => value === "all" || value === "open" || value === "reported";
/** What the user picked on the page: the run, the finding filter, a model filter and the expanded finding. */
export interface AgentRunState {
    runId: string;
    filter: AgentRunFilter;
    model: string;
    selected: string;
}

export interface RunFinding {
    id: string;
    /** The finding's first sentence or line as inline Markdown, with each link reduced to its label. */
    title: string;
    /**
     * The rest of the finding body, which the detail shows below the row's title; empty when nothing follows.
     * The whole body when the title dropped a link, so the link stays clickable.
     */
    problem: string;
    category: string;
    severity: string;
    criticality: Criticality | null;
    criticalityNote: string;
    file: string;
    location: string;
    code: string;
    codeLabel: string;
    codeTruncated: boolean;
    revision: string;
    disposition: string;
    dispositionNote: string;
    open: boolean;
    resolution: ReviewMessage | null;
    contributors: string[];
    rating: "useful" | "not-useful" | "unrated";
    assessmentLabel: string;
    agree: number;
    voters: number;
    // Derived from the recorded assessment and the consensus votes. Reviewers do not report a confidence score.
    confidence: "high" | "medium" | "low" | "unknown";
    confidenceNote: string;
    /** Lines a simplification would save; null for other findings and for runs that did not estimate lines. */
    estimate: { label: string; detail: string } | null;
    /** Whether Approve is available now, and why not when it is not. The only place that decides it. */
    approval: FindingApproval;
    thread: ReviewThread;
}

/** What to do about the open findings of a finished run, and why they are still open. */
export interface NextStep {
    kind: "ready" | "blocked";
    /** Threads the bulk Apply approves: approvable, and not rated not useful by consensus or by you. */
    ready: string[];
    /** Ready findings requiring a current-code recheck before applying. */
    recheck: string[];
    /** Open findings no one has approved or fixed yet. */
    open: number;
    reason: string;
}

type DecisionsSummary =
    | { kind: "failed" | "pending"; message: string }
    | { kind: "completed"; message: string; title: string };

function decisionsOf(run: AgentReviewRun, findings: AgentFinding[]): DecisionsSummary | null {
    if (!run.triage) return null;
    const decider = run.transport === "sessions" ? "The consensus sub-session" : "The child session";
    if (run.triage.state === "failed") {
        return { kind: "failed", message: `${decider} could not decide what to fix${run.triage.error ? `: ${run.triage.error}` : "."}` };
    }
    if (run.triage.state !== "completed") return { kind: "pending", message: `${decider} is deciding what to fix.` };
    const count = (decision: FindingTriage["decision"]) => findings.filter((thread) => thread.agentReview.triage?.decision === decision).length;
    const ask = count("ask");
    const parts = [`${count("fix")} to fix`, `${count("skip")} skipped`, `${ask} need${ask === 1 ? "s" : ""} your input`];
    const undecided = findings.filter((thread) => !thread.agentReview.triage).length;
    if (undecided) parts.push(`${undecided} undecided`);
    return {
        kind: "completed", message: `Decisions: ${parts.join(" · ")}`,
        title: `${decider} decided whether to fix, skip, or ask you about each published finding. Your usefulness votes are recorded separately.`,
    };
}

const ASSESSMENTS: Record<string, string> = { confirmed: "Confirmed", "pre-existing": "Pre-existing", rejected: "Rejected", unverified: "Unverified" };

function confidenceOf(finding: NonNullable<ReviewThread["agentReview"]>) {
    const votes = finding.votes ?? [];
    const agree = votes.filter((v) => v.decision === "agree").length;
    const confirmed = finding.assessment === "confirmed"
        && !finding.contributions?.some((c) => c.assessment !== undefined && c.assessment !== "confirmed");
    const level = finding.assessment !== "confirmed" ? "low" as const : !votes.length ? "unknown" as const
        : agree === votes.length && confirmed ? "high" as const : agree * 2 > votes.length ? "medium" as const : "low" as const;
    const dissent = votes.filter((v) => v.decision !== "agree").map((v) => `${v.model}: ${v.decision}`);
    const note = `${ASSESSMENTS[finding.assessment] ?? "Assessment not recorded"} by the reviewer`
        + (votes.length ? `; ${agree}/${votes.length} reviewers agreed in consensus${dissent.length ? ` (${dissent.join(", ")})` : ""}` : "; no consensus votes recorded")
        + (confirmed ? "" : "; at least one reviewer did not confirm it")
        + ". Derived from those records; reviewers do not report a confidence score.";
    return { agree, voters: votes.length, confidence: level, confidenceNote: note };
}

function estimateView(estimate: LineEstimate | undefined): NonNullable<RunFinding["estimate"]> {
    if (!estimate) return { label: "Lines not estimated", detail: "Not every reviewer who proposed this simplification estimated its size, so no estimate was published." };
    const { replaced, saved } = lineSavings(estimate);
    return { label: `${saved > 0 ? "−" : saved < 0 ? "+" : "±"}${Math.abs(saved)} lines`,
        detail: `Replaces ${replaced} added lines with an estimated ${estimate.replacementLines}: the most conservative reviewer estimate. Not a measured saving.` };
}

function findingView(thread: AgentFinding, run: AgentReviewRun, currentRevisionId: string | null, outstanding: boolean): RunFinding {
    const finding = thread.agentReview!;
    const body = (thread.messages[0]?.body ?? "").trim();
    // A finding row is a button, so its title cannot hold a clickable link.
    const lead = markdownLead(body);
    const anchor = thread.anchor;
    const lines = anchor?.selectedLines?.length ? anchor.selectedLines : anchor?.hunkText?.split("\n") ?? [];
    const resolution = findingResolution(thread);
    const resolutionLabel = resolution?.outcome === "changed" ? "Fixed"
        : resolution?.outcome === "already-fixed" ? "Already fixed" : "No longer applies";
    const contributors = [...new Set([finding.model, ...(finding.contributions ?? []).map((c) => c.model),
        ...run.results.filter((r) => r.threadIds.includes(thread.threadId)).map((r) => r.model)])].filter(Boolean);
    return {
        id: thread.threadId,
        // Drop only a marker the renderer reads as a heading, since the title is the only copy of this text.
        title: lead.title.replace(/^#{1,6}\s+/, "") || "Finding description not recorded",
        problem: lead.needsFullText ? body : lead.rest,
        category: finding.category === "bug" ? "Bug" : finding.category === "simplification" ? "Simplification" : finding.category === "suggestion" ? "Suggestion" : "Issue",
        severity: Object.hasOwn(FINDING_SEVERITIES, finding.severity) ? finding.severity : "unknown",
        criticality: finding.criticality ?? null,
        criticalityNote: finding.criticality ? "Consequence if left unfixed. Median reviewer rating; see individual votes under Evidence & attribution."
            : finding.votes?.some((v) => v.criticality === null) ? "Insufficient evidence to rate the consequence. See the reviewers' reasons under Evidence & attribution."
            : "This finding has no recorded criticality rating. Merge priority and confidence do not determine criticality.",
        file: anchor?.path ?? "Review-wide",
        location: anchor?.path ? `${anchor.path}${anchor.startLine != null ? `:${anchor.startLine}${anchor.endLine && anchor.endLine !== anchor.startLine ? `–${anchor.endLine}` : ""}` : ""}` : "Review-wide · no file anchor",
        code: lines.slice(0, 24).join("\n"),
        codeLabel: anchor?.selectedLines?.length ? "Selected code at review time" : "Saved diff at review time",
        codeTruncated: lines.length > 24,
        revision: finding.revisionId,
        disposition: resolution ? resolutionLabel : thread.status === "active" ? (outstanding ? "Open" : "Discussion only")
            : thread.status === "wontfix" ? "Won't fix" : thread.status === "resolved" ? "Resolved" : "Closed",
        dispositionNote: resolution ? "An agent reported this finding addressed. Its notes and evidence are under Outcome; the canvas does not independently verify them."
            : thread.status === "active" ? "No code change has been reported." : "Closed without a reported code change.",
        open: outstanding,
        resolution,
        contributors,
        rating: finding.usefulness ?? (finding.triage?.decision === "fix" ? "useful" : finding.triage?.decision === "skip" ? "not-useful" : "unrated"),
        assessmentLabel: ASSESSMENTS[finding.assessment] ?? "Assessment not recorded",
        ...confidenceOf(finding),
        estimate: run.unifiedSimplification && run.focus !== "review" && finding.category === "simplification" ? estimateView(finding.lineEstimate) : null,
        approval: findingApproval(thread, currentRevisionId),
        thread,
    };
}

// Why the open findings were not applied, in the order a person would look: the review's mode, then what consensus did.
function whyNotApplied(run: AgentReviewRun, pending: RunFinding[]): string {
    if (!discussesFindings(run.triageMode)) return "This review was read-only, so no one decided what to fix.";
    const triage = run.triage;
    if (triage?.state === "failed") return `The consensus session could not decide what to fix${triage.error ? `: ${triage.error}` : "."}`;
    if (!triage || triage.state !== "completed") return triage ? "The consensus session is still deciding what to fix." : "The consensus session recorded no decisions.";
    if (run.triageMode === "ask") return "Your setting asks you before fixing, so nothing was applied automatically.";
    if (run.triageMode === "required") return "This run automatically approves only recommended Required and Critical fixes. Other eligible findings can be approved manually.";
    const count = (decision: string) => pending.filter((f) => f.thread.agentReview?.triage?.decision === decision).length;
    const parts = [[count("skip"), "skipped"], [count("ask"), "need your input"], [count("fix"), "marked to fix but not approved"],
        [pending.filter((f) => !f.thread.agentReview?.triage).length, "got no decision"]]
        .flatMap(([n, label]) => n ? [`${n} ${label}`] : []);
    return `Consensus decided not to apply these automatically: ${parts.join(", ")}.`;
}

function nextStepOf(run: AgentReviewRun, findings: RunFinding[]): NextStep | null {
    const pending = findings.filter((f) => f.open && f.approval.state !== "approved");
    if (!pending.length) return null;
    const eligible = pending.filter((f) => (f.approval.state === "ready" || f.approval.state === "revalidate") && f.rating !== "not-useful");
    const ready = eligible.map((f) => f.id);
    const recheck = eligible.filter((f) => f.approval.state === "revalidate").map((f) => f.id);
    if (ready.length) return { kind: "ready", ready, recheck, open: pending.length, reason: whyNotApplied(run, pending) };
    return { kind: "blocked", ready: [], recheck: [], open: pending.length,
        reason: `${whyNotApplied(run, pending)} Nothing here can be applied in bulk; open a finding to approve or discuss it.` };
}

function statusOf(run: AgentReviewRun, findings: AgentFinding[], outstanding: ReadonlySet<string>): { state: string; label: string } {
    if (run.state === "stopping") return { state: "stopping", label: "Stopping…" };
    if (run.state === "sending" || run.state === "queued" || run.state === "running") return { state: run.state, label: "Running" };
    if (run.state === "completed") {
        const pending = findings.filter((thread) => outstanding.has(thread.threadId));
        const deliveries = pending.flatMap((thread) => thread.messages.filter((m) => m.author === "user").map((m) => m.delivery?.state));
        if (deliveries.includes("processing")) return { state: "fixing", label: "Fixes in progress" };
        if (deliveries.includes("queued") || deliveries.includes("saving")) return { state: "fixes-queued", label: "Fixes queued" };
        if (run.triage?.state === "requested" || run.triage?.state === "discussing") return { state: "triaging", label: "Deciding fixes" };
        if (pending.length || run.triage?.state === "failed") return { state: "needs-attention", label: "Needs attention" };
        return { state: run.state, label: "Completed" };
    }
    if (run.state === "partial") return { state: run.state, label: "Incomplete" };
    if (run.state === "failed") return { state: run.state, label: "Failed" };
    if (run.state === "stopped") return { state: run.state, label: "Stopped" };
    return { state: run.state, label: "Closed" };
}

const workingMs = (durations: number[] | undefined) =>
    durations?.length && durations.every((n) => Number.isFinite(n) && n >= 0) ? durations : null;

// A reviewer's first message is its review; later messages are the discussion and the vote.
function sessionFigures(run: AgentReviewRun, id: string | undefined) {
    const record = id ? run.sessionUsage?.[id] : undefined;
    const durations = workingMs(record?.requestMs);
    return {
        ms: durations ? durations.reduce((s, n) => s + n, 0) : null,
        reviewMs: durations ? durations[0] ?? 0 : null,
        laterMs: durations ? durations.slice(1).reduce((s, n) => s + n, 0) : null,
        credits: record && record.status !== "unavailable" ? record.totalNanoAiu ?? null : null,
        partial: record?.status === "partial",
    };
}

const elapsed = (start: string | undefined, end: string | undefined) => {
    const ms = Date.parse(end ?? "") - Date.parse(start ?? "");
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
};

// Newer runs estimate each published simplification finding; older runs estimated each agreed Ponytail group.
function estimatedReduction(run: AgentReviewRun, findings: RunFinding[], additions: number | undefined) {
    const unavailable = (detail: string) => ({ label: "Not estimated", detail });
    if (run.state !== "completed" || !run.consensus) return unavailable("A completed consensus review is needed.");
    if (!additions) return unavailable("No added-line baseline is available for the reviewed revision.");
    let estimates: (LineEstimate | undefined)[];
    if (run.unifiedSimplification) {
        if (run.focus === "review") return unavailable("This run did not review for simplification.");
        estimates = findings.filter((f) => f.thread.agentReview?.category === "simplification"
            && f.thread.agentReview.assessment === "confirmed").map((f) => f.thread.agentReview?.lineEstimate);
        if (!estimates.length) return unavailable("No confirmed simplification was published.");
    } else {
        if (!run.results.length || run.results.some((r) => r.ponytail?.status !== "used")) return unavailable("Not all reviewers assessed simplification.");
        // Different reviewers can describe the same remedy. Count one complete, conservative estimate per agreed group.
        estimates = run.consensus.filter((g) => g.kind === "ponytail" && g.votes.length && g.votes.every((v) => v.decision === "agree"))
            .map((group) => group.sources.flatMap(({ model, index }) => run.results.find((r) => r.model === model)?.ponytail?.benefits[index]?.lineEstimate ?? [])
                .sort((a, b) => lineSavings(a).saved - lineSavings(b).saved)[0]);
    }
    const counted: LineEstimate["ranges"] = [];
    let replaced = 0, replacements = 0;
    for (const estimate of estimates) {
        if (!estimate) return unavailable("An agreed simplification has no line estimate. Agreement alone does not quantify savings.");
        for (const r of estimate.ranges) {
            if (counted.some((c) => c.path === r.path && c.startLine <= r.endLine && c.endLine >= r.startLine)) {
                return unavailable("Agreed simplifications replace overlapping lines; their estimates cannot be added independently.");
            }
            counted.push(r);
        }
        replaced += lineSavings(estimate).replaced;
        replacements += estimate.replacementLines;
    }
    if (replaced > additions) return unavailable("The estimated ranges exceed the reviewed revision's added lines.");
    const saved = replaced - replacements;
    const pct = Math.abs(saved) * 100 / additions;
    const magnitude = pct > 0 && pct < 0.1 ? "<0.1" : String(Number(pct.toFixed(1)));
    return { label: `Estimated ${magnitude}% ${saved < 0 ? "more" : "fewer"} added lines`,
        detail: `${replaced} reviewed added lines replaced by an estimated ${replacements}; baseline: ${additions} added lines in ${run.revisionId}. Each agreed simplification counts once. Not a measured saving.` };
}

export interface AgentRunPage {
    /** Every recorded run, plus notices and comments from runs that are no longer recorded. */
    reviews: AgentReviewsView;
    /** The selected run, or null when no run is recorded. */
    detail: ReturnType<typeof runDetail> | null;
}

export function agentRunView(review: Review, state: AgentRunState, hasDraftReply: (threadId: string) => boolean): AgentRunPage {
    const reviews = agentReviewsView(review, hasDraftReply);
    const selectedRun = reviews.runs.find((r) => r.run.runId === state.runId) ?? reviews.runs[0];
    return { reviews, detail: selectedRun ? runDetail(review, reviews, selectedRun, state) : null };
}

function runDetail(review: Review, all: AgentReviewsView, selectedRun: AgentReviewsView["runs"][number], state: AgentRunState) {
    const run = selectedRun.run;
    const unified = run.unifiedSimplification === true;
    const findings = selectedRun.findings.map((thread) => findingView(thread, run, review.currentRevisionId, all.outstanding.has(thread.threadId))).sort((a, b) =>
        Number(b.open) - Number(a.open)
        || (Object.keys(FINDING_SEVERITIES).indexOf(a.severity) + 1 || 99) - (Object.keys(FINDING_SEVERITIES).indexOf(b.severity) + 1 || 99)
        || criticalityRank(a.criticality) - criticalityRank(b.criticality)
        || a.file.localeCompare(b.file));
    const filtered = findings.filter((f) => (state.filter === "all" || (state.filter === "open" ? f.open : f.resolution !== null))
        && (!state.model || f.contributors.includes(state.model)));
    const selected = filtered.find((f) => f.id === state.selected) ?? null;
    const complete = run.state === "completed";
    // Until consensus has decided (or a legacy run published findings), nothing is kept or rejected yet.
    const decided = Boolean(run.consensus) || findings.length > 0;
    const useful = findings.filter((f) => f.rating === "useful").length;
    const rated = findings.filter((f) => f.rating !== "unrated").length;
    const humanRated = findings.filter((f) => f.thread.agentReview!.usefulness !== undefined).length;
    const reported = findings.filter((f) => f.resolution !== null).length;
    const reportWithChecks = findings.filter((f) => f.resolution?.verification?.trim()).length;
    const open = findings.filter((f) => f.open).length;
    const active = isActiveAgentRun(run);
    const models = run.models.map((model, index) => {
        const result = run.results.find((r) => r.model === model);
        const contributed = findings.filter((f) => f.contributors.includes(model));
        // A sub-session reviewer is timed once it reports; until then its working time is still growing.
        const untimed = run.transport === "sessions" && active && !result?.finishedAt;
        const session = sessionFigures(run, untimed ? undefined : run.sessions?.reviewers[model]);
        const reportMs = result?.state === "completed" ? elapsed(run.createdAt, result.finishedAt) : null;
        const billing = run.reviewerUsage?.[model];
        const proposals = result?.candidates?.length ?? run.consensus?.filter((g) =>
            g.kind === "finding" && g.sources.some((s) => s.model === model)).length
            ?? (run.protocol !== "consensus-v1" && result?.state === "completed" ? result.threadIds.length : null);
        const others = findings.filter((f) => !f.contributors.includes(model));
        // A legacy consensus thread can name its lead author without listing its coauthors.
        const authorsKnown = Boolean(result?.threadIds) || others.every((f) => f.thread.agentReview?.contributions?.length
            || (run.protocol !== "consensus-v1" && f.contributors.length));
        const publishedKnown = authorsKnown && (decided || (complete && result?.state === "completed"))
            && !result?.threadIds.some((id) => !contributed.some((f) => f.id === id));
        const voteOnly = others.filter((f) => f.thread.agentReview?.votes?.some((v) => v.model === model && v.decision === "agree"));
        const votesKnown = publishedKnown && others.every((f) => f.thread.agentReview?.votes?.some((v) => v.model === model));
        const opportunities = unified ? contributed.filter((f) => f.estimate !== null).length
            : selectedRun.simplifications.filter((s) => s.threadId && s.reporters.includes(model)).length;
        const useful = contributed.filter((f) => f.rating === "useful").length;
        const notUseful = contributed.filter((f) => f.rating === "not-useful").length;
        return {
            model, index, proposals, published: publishedKnown ? contributed.length : null,
            voteOnly: votesKnown ? voteOnly.map(({ id, title }) => ({ id, title })) : null,
            sole: contributed.filter((f) => f.contributors.length === 1).length,
            shared: contributed.filter((f) => f.contributors.length > 1).length,
            reported: contributed.filter((f) => f.resolution).length,
            useful, notUseful, unrated: contributed.length - useful - notUseful,
            rejected: proposals === null || !publishedKnown ? null : Math.max(0, proposals - contributed.length),
            opportunities, ms: session.ms, reviewMs: session.reviewMs, laterMs: session.laterMs, reportMs,
            credits: billing?.status !== "unavailable" ? billing?.totalNanoAiu ?? null : null,
            partial: billing?.status === "partial",
            summary: result ? result.summary ?? result.error ?? "No coverage or verification summary recorded." : "No report saved.",
            failed: result?.state === "failed",
        };
    });
    const coordination = run.transport === "sessions"
        // Coordinator times are shown once the run ends, when they are complete.
        ? (["root", "consensus"] as const).map((role) => {
            const figures = sessionFigures(run, run.sessions?.[role]);
            return { role, ...figures, ms: active ? null : figures.ms, present: Boolean(run.sessions?.[role]) };
        })
        : [];
    const proposalTotal = models.every((m) => m.proposals !== null) ? models.reduce((s, m) => s + (m.proposals ?? 0), 0) : null;
    const groupTotal = run.consensus?.filter((g) => g.kind === "finding").length ?? null;
    const severityCounts = [...Object.keys(FINDING_SEVERITIES), "unknown"].flatMap((severity) => {
        const count = findings.filter((f) => f.severity === severity).length;
        return count ? [{ severity, label: FINDING_SEVERITIES[severity] ?? "Severity not reported", count }] : [];
    });
    const severityGroups = severityCounts.map(({ severity, label }) => ({ severity, label, entries: filtered.filter((f) => f.severity === severity) }))
        .filter((g) => g.entries.length);
    const criticalityCounts = [...CRITICALITY_LEVELS, null].flatMap((level) => {
        const count = findings.filter((f) => f.criticality === level).length;
        return count ? [{ level, count }] : [];
    });
    // Newer runs publish simplifications as findings; older runs kept them as separately voted Ponytail groups.
    const simplificationFindings = findings.filter((f) => f.estimate !== null);
    const opportunityCount = unified ? simplificationFindings.length : selectedRun.simplifications.filter((s) => s.threadId !== null).length;
    const hasSimplification = unified ? run.focus !== "review" : Boolean(selectedRun.ponytailOutcome || selectedRun.report);
    // Like findings, simplifications are shown only once the reviewers have voted on them.
    const simplificationEmpty = run.consensus ? (unified ? "Consensus published no simplifications." : "No simplification proposals were recorded.")
        : isActiveAgentRun(run) ? "Simplifications appear after the reviewers report, discuss and vote."
        : run.protocol === "consensus-v1" ? "This run ended before the reviewers voted on simplifications."
        : "This run did not record votes on simplifications.";
    // Without votes, each reviewer's own proposals are kept as records rather than presented as results.
    const unvotedSimplifications: ModelProposal[] = run.consensus ? [] : run.results.flatMap((r) => (r.ponytail?.benefits ?? [])
        .map((b) => ({ model: r.model, title: b.proposal, body: b.benefit, location: "", evidence: b.evidence ?? null })));
    return {
        run, complete, active, decided, stopping: run.state === "stopping", selectedRun, findings, filtered, selected,
        severityGroups, severityCounts, criticalityCounts, coordination, proposalTotal, groupTotal,
        // The client accepts legacy runs recorded without a start time.
        runs: all.runs.map(({ run: r, countLabel, findings: own }) => ({ id: r.runId,
            label: [r.revisionId, statusOf(r, own, all.outstanding).label, r.createdAt ? r.createdAt.slice(0, 16).replace("T", " ") : "", countLabel]
                .filter(Boolean).join(" · ") })),
        open, reported, reportWithChecks,
        decisions: decisionsOf(run, selectedRun.findings),
        status: statusOf(run, selectedRun.findings, all.outstanding),
        // Changed code alone needs no action (each finding is rechecked before it is applied), so it only offers a rerun.
        rerunRevisionId: selectedRun.codeChanged ? review.currentRevisionId : null,
        nextStep: active ? null : nextStepOf(run, findings),
        resolved: findings.filter((f) => f.thread.status === "resolved").length,
        useful, rated, humanRated,
        ratingSource: `${humanRated} human rating${humanRated === 1 ? "" : "s"} · ${rated - humanRated} agent assessment${rated - humanRated === 1 ? "" : "s"} · ${findings.length - rated} unrated`,
        models, hasSimplification, simplificationEmpty, unvotedSimplifications, simplificationFindings, opportunityCount,
        reduction: estimatedReduction(run, findings, review.revisions.find((r) => r.revisionId === run.revisionId)?.additions),
    };
}

export type AgentRunDetail = NonNullable<AgentRunPage["detail"]>;
