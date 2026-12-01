// Read-only design experiment: information hierarchies over the same stored review.
import type { AgentReviewRun, Criticality, PonytailLineEstimate, Review, ReviewMessage, ReviewThread } from "../../types/review.js";
import { agentReviewsView, FINDING_SEVERITIES, isActiveAgentRun } from "./agent-reviews-view.mjs";
import { CRITICALITY_LEVELS } from "./contracts.mjs";

export const CRITICALITY_LABELS: Record<Criticality, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
// Unrated findings sort after every rated level.
const criticalityRank = (level: Criticality | null) => level ? CRITICALITY_LEVELS.indexOf(level) : CRITICALITY_LEVELS.length;

export const REVIEW_DESIGNS = ["dense", "brief", "workbench", "scorecard", "current"] as const;
export type ReviewDesign = typeof REVIEW_DESIGNS[number];
export const isReviewDesign = (value: unknown): value is ReviewDesign => REVIEW_DESIGNS.some((v) => v === value);
export type DesignTab = "findings" | "simplifications" | "models" | "audit";
export interface DesignState {
    variant: ReviewDesign;
    runId: string;
    tab: DesignTab;
    filter: "all" | "open" | "reported";
    model: string;
    selected: string;
}

export interface DesignFinding {
    id: string;
    title: string;
    body: string;
    category: string;
    severity: string;
    severityLabel: string;
    criticality: Criticality | null;
    criticalityNote: string;
    file: string;
    location: string;
    code: string;
    codeLabel: string;
    codeTruncated: boolean;
    revision: string;
    disposition: string;
    open: boolean;
    fix: ReviewMessage | null;
    contributors: string[];
    rating: "useful" | "not-useful" | "unrated";
    assessmentLabel: string;
    agree: number;
    voters: number;
    // Derived from the recorded assessment and the consensus votes. Reviewers do not report a confidence score.
    confidence: "high" | "medium" | "low" | "unknown";
    confidenceNote: string;
    thread: ReviewThread;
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

function findingView(thread: ReviewThread): DesignFinding {
    const finding = thread.agentReview!;
    const body = thread.messages[0]?.body ?? "";
    const first = body.trim().split(/\r?\n|(?<=[.!?])\s+/, 1)[0] || "Finding description not recorded";
    const anchor = thread.anchor;
    const lines = anchor?.selectedLines?.length ? anchor.selectedLines : anchor?.hunkText?.split("\n") ?? [];
    const fix = [...thread.messages].reverse().find((m) => m.author === "agent" && m.outcome === "changed") ?? null;
    const contributors = [...new Set(finding.contributions?.length ? finding.contributions.map((c) => c.model) : [finding.model])].filter(Boolean);
    return {
        id: thread.threadId,
        title: first.replace(/^#+\s*/, "").replace(/`/g, ""),
        body,
        category: finding.category === "bug" ? "Bug" : finding.category === "simplification" ? "Simplification" : finding.category === "suggestion" ? "Suggestion" : "Issue",
        severity: Object.hasOwn(FINDING_SEVERITIES, finding.severity) ? finding.severity : "unknown",
        severityLabel: FINDING_SEVERITIES[finding.severity] ?? "Severity not recorded",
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
        disposition: thread.status === "active" ? (fix ? "Open · fix reported" : "Open") : fix ? "Fix reported"
            : thread.status === "wontfix" ? "Won't fix" : thread.status === "resolved" ? "Resolved · no fix report" : "Closed · no fix report",
        open: thread.status === "active",
        fix,
        contributors,
        rating: finding.usefulness ?? (finding.triage?.decision === "fix" ? "useful" : finding.triage?.decision === "skip" ? "not-useful" : "unrated"),
        assessmentLabel: ASSESSMENTS[finding.assessment] ?? "Assessment not recorded",
        ...confidenceOf(finding),
        thread,
    };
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

// "gpt-6.2-sol" reads as "sol"; a collision falls back to the full name. Full names stay in titles.
export function shortModels(models: string[]): Record<string, string> {
    const short = models.map((m) => m.replace(/^gpt-[\d.]+-/, ""));
    return Object.fromEntries(models.map((m, i) => [m, short.filter((s) => s === short[i]).length > 1 ? m : short[i]]));
}

const elapsed = (start: string | undefined, end: string | undefined) => {
    const ms = Date.parse(end ?? "") - Date.parse(start ?? "");
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
};

function estimatedReduction(run: AgentReviewRun, additions: number | undefined) {
    const unavailable = (detail: string) => ({ label: "Not estimated", detail });
    if (run.state !== "completed" || !run.consensus) return unavailable("A completed consensus review is needed.");
    if (!additions) return unavailable("No added-line baseline is available for the reviewed revision.");
    if (!run.results.length || run.results.some((r) => r.ponytail?.status !== "used")) return unavailable("Not all reviewers assessed simplification.");
    const counted: PonytailLineEstimate["ranges"] = [];
    let replaced = 0, replacements = 0;
    for (const group of run.consensus) {
        if (group.kind !== "ponytail" || !group.votes.length || !group.votes.every((v) => v.decision === "agree")) continue;
        // Different reviewers can describe the same remedy. Count one complete, conservative estimate per agreed group.
        const estimates = group.sources.flatMap(({ model, index }) => {
            const estimate = run.results.find((r) => r.model === model)?.ponytail?.benefits[index]?.lineEstimate;
            if (!estimate) return [];
            const lines = estimate.ranges.reduce((n, r) => n + r.endLine - r.startLine + 1, 0);
            return [{ estimate, lines, saved: lines - estimate.replacementLines }];
        }).sort((a, b) => a.saved - b.saved);
        const selected = estimates[0];
        if (!selected) return unavailable("An agreed proposal has no line estimate. Agreement alone does not quantify savings.");
        for (const r of selected.estimate.ranges) {
            if (counted.some((c) => c.path === r.path && c.startLine <= r.endLine && c.endLine >= r.startLine)) {
                return unavailable("Agreed proposals replace overlapping lines; their estimates cannot be added independently.");
            }
            counted.push(r);
        }
        replaced += selected.lines;
        replacements += selected.estimate.replacementLines;
    }
    if (replaced > additions) return unavailable("The estimated ranges exceed the reviewed revision's added lines.");
    const saved = replaced - replacements;
    const pct = Math.abs(saved) * 100 / additions;
    const magnitude = pct > 0 && pct < 0.1 ? "<0.1" : String(Number(pct.toFixed(1)));
    return { label: `Estimated ${magnitude}% ${saved < 0 ? "more" : "fewer"} added lines`,
        detail: `${replaced} reviewed added lines replaced by an estimated ${replacements}; baseline: ${additions} added lines in ${run.revisionId}. Each agreed proposal counts once. Not a measured saving.` };
}

export function reviewDesignView(review: Review, state: DesignState) {
    const all = agentReviewsView(review, () => false);
    const selectedRun = all.runs.find((r) => r.run.runId === state.runId) ?? all.runs[0] ?? null;
    if (!selectedRun) return null;
    const run = selectedRun.run;
    const findings = selectedRun.findings.map(findingView).sort((a, b) =>
        Number(b.open) - Number(a.open)
        || (Object.keys(FINDING_SEVERITIES).indexOf(a.severity) + 1 || 99) - (Object.keys(FINDING_SEVERITIES).indexOf(b.severity) + 1 || 99)
        || criticalityRank(a.criticality) - criticalityRank(b.criticality)
        || a.file.localeCompare(b.file));
    const filtered = findings.filter((f) => (state.filter === "all" || (state.filter === "open" ? f.open : f.fix !== null))
        && (!state.model || f.contributors.includes(state.model)));
    const selected = filtered.find((f) => f.id === state.selected) ?? null;
    const complete = run.state === "completed";
    const ratings = findings.map(({ thread }) => ({
        human: thread.agentReview!.usefulness,
        effective: thread.agentReview!.usefulness ?? (thread.agentReview!.triage?.decision === "fix" ? "useful"
            : thread.agentReview!.triage?.decision === "skip" ? "not-useful" : undefined),
    }));
    const useful = ratings.filter((r) => r.effective === "useful").length;
    const rated = ratings.filter((r) => r.effective !== undefined).length;
    const humanRated = ratings.filter((r) => r.human !== undefined).length;
    const reported = findings.filter((f) => f.fix !== null).length;
    const reportWithChecks = findings.filter((f) => f.fix?.verification?.trim()).length;
    const open = findings.filter((f) => f.open).length;
    const names = shortModels(run.models);
    const models = run.models.map((model, index) => {
        const result = run.results.find((r) => r.model === model);
        const contributed = findings.filter((f) => f.contributors.includes(model));
        const session = sessionFigures(run, run.sessions?.reviewers[model]);
        const working = session.ms;
        const ms = working ?? elapsed(run.transport === "sessions" ? run.launches?.[`reviewer:${model}`]?.startedAt
            : run.workers ? run.createdAt : undefined, result?.finishedAt);
        const billing = run.reviewerUsage?.[model];
        const proposals = result?.candidates?.length ?? null;
        const opportunities = selectedRun.simplifications.filter((s) => s.threadId && s.reporters.includes(model)).length;
        const useful = contributed.filter((f) => f.rating === "useful").length;
        const notUseful = contributed.filter((f) => f.rating === "not-useful").length;
        return {
            model, index, short: names[model] ?? model, proposals, published: contributed.length,
            sole: contributed.filter((f) => f.contributors.length === 1).length,
            shared: contributed.filter((f) => f.contributors.length > 1).length,
            reported: contributed.filter((f) => f.fix).length,
            useful, notUseful, unrated: contributed.length - useful - notUseful,
            rejected: proposals === null ? null : Math.max(0, proposals - contributed.length),
            opportunities, ms, reviewMs: working !== null ? session.reviewMs : null, laterMs: working !== null ? session.laterMs : null,
            timeLabel: working !== null ? "Working time, including discussion" : "Time to initial report",
            credits: billing?.status !== "unavailable" ? billing?.totalNanoAiu ?? null : null,
            partial: billing?.status === "partial",
            summary: result?.summary ?? result?.error ?? "No report saved.",
            failed: result?.state === "failed",
        };
    });
    const coordination = run.transport === "sessions"
        ? (["root", "consensus"] as const).map((role) => ({ role, ...sessionFigures(run, run.sessions?.[role]), present: Boolean(run.sessions?.[role]) }))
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
        return count ? [{ level, label: level ? CRITICALITY_LABELS[level] : "Not rated", count }] : [];
    });
    const grouped = new Map<string, DesignFinding[]>();
    for (const finding of filtered) grouped.set(finding.file, [...grouped.get(finding.file) ?? [], finding]);
    const opportunityCount = selectedRun.simplifications.filter((s) => s.threadId !== null).length;
    const hasPonytail = Boolean(selectedRun.ponytailOutcome);
    return {
        run, complete, active: isActiveAgentRun(run), selectedRun, findings, filtered, selected,
        files: [...grouped].map(([file, entries]) => ({ file, entries })),
        severityGroups, severityCounts, criticalityCounts, coordination, proposalTotal, groupTotal,
        runs: all.runs.map(({ run: r }) => ({ id: r.runId, label: `${r.revisionId} · ${r.state} · ${r.createdAt.slice(0, 16).replace("T", " ")}` })),
        open, reported, reportWithChecks,
        resolved: findings.filter((f) => f.thread.status === "resolved").length,
        useful, rated, humanRated,
        ratingPercent: complete && rated > 0 ? Math.round(100 * useful / rated) : null,
        ratingSource: `${humanRated} human rating${humanRated === 1 ? "" : "s"} · ${rated - humanRated} agent assessment${rated - humanRated === 1 ? "" : "s"} · ${findings.length - rated} unrated`,
        models, hasPonytail, opportunityCount, reduction: estimatedReduction(run, review.revisions.find((r) => r.revisionId === run.revisionId)?.additions),
        opportunityTotal: complete && run.consensus ? selectedRun.simplifications.length : null,
        outcome: !complete ? (isActiveAgentRun(run) ? "Review still in progress" : "Review did not complete")
            : !findings.length ? "No issues published" : open ? `${open} finding${open === 1 ? " needs" : "s need"} attention`
                : reported === findings.length ? `${reported} fixes reported` : "No open finding threads",
        note: !complete ? run.error ?? "Partial evidence is available below. This is not a clean review result."
            : reported ? `${reported} of ${findings.length} findings have a change report; ${reportWithChecks} include verification notes.`
                : `${findings.length} published findings. Closed threads are not treated as verified fixes.`,
        older: run.revisionId !== review.currentRevisionId,
    };
}

export type ReviewDesignView = NonNullable<ReturnType<typeof reviewDesignView>>;
