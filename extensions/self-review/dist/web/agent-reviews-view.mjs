export const FINDING_SEVERITIES = { critical: "Critical", required: "Required", optional: "Optional", nit: "Nit", fyi: "FYI" };
const ACTIVE_RUN_STATES = new Set(["sending", "queued", "running", "stopping"]);
export const isActiveAgentRun = (run) => ACTIVE_RUN_STATES.has(run.state);
const isFinding = (thread) => Boolean(thread.agentReview);
function comments(findings, hasDraftReply) {
    const open = findings.filter((thread) => thread.status === "active");
    const closed = findings.filter((thread) => thread.status !== "active");
    return { open, closed, closedExpanded: closed.some((thread) => hasDraftReply(thread.threadId)) };
}
function proposal(thread) {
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
function ponytailOutcome(run, simplifications) {
    if (run.unifiedSimplification)
        return null; // Its simplifications are findings.
    const reports = run.results.flatMap((r) => r.ponytail ? [r.ponytail] : []);
    if (!reports.length && !simplifications.length && !run.ponytailThreadId && !run.skills?.some((s) => s.role === "ponytail"))
        return null;
    const published = simplifications.filter((s) => s.threadId !== null).length;
    if (published)
        return `${published} agreed simplification${published === 1 ? "" : "s"}`;
    if (run.ponytailThreadId)
        return "Overview published"; // Older overviews have no per-group votes.
    if (run.state === "stopping")
        return "Stopping";
    if (isActiveAgentRun(run) && run.results.length < run.models.length)
        return "Awaiting reports";
    if (!reports.some((r) => r.status === "used"))
        return reports.length ? "Unavailable" : "No report";
    if (run.consensus)
        return "No agreed simplifications";
    if (isActiveAgentRun(run))
        return run.protocol === "consensus-v1" ? "Awaiting consensus" : "Awaiting publication";
    if (run.state === "completed" && run.protocol !== "consensus-v1")
        return "No simplifications published";
    return "Not finalized";
}
function consensusView(run, findings) {
    const entry = (key, content, reporters, votes, threadId) => ({
        key, ...content, reporters, votes, threadId,
    });
    const unpublished = [];
    const simplifications = [];
    for (const [index, group] of (run.consensus ?? []).entries()) {
        const source = group.sources[0];
        const result = source && run.results.find((r) => r.model === source.model);
        const reporters = [...new Set(group.sources.map((s) => s.model))];
        if (group.kind === "finding") {
            const candidate = result && result.candidates?.[source.index];
            if (findings.some((f) => f.threadId === candidate?.threadId))
                continue;
            unpublished.push(entry(`group:${index}`, proposal(candidate), reporters, group.votes, null));
        }
        else if (group.kind === "ponytail") {
            const contributions = group.sources.flatMap(({ model, index: i }) => {
                const benefit = run.results.find((r) => r.model === model)?.ponytail?.benefits[i];
                return benefit ? [{ model, title: benefit.proposal, body: benefit.benefit, location: "", evidence: benefit.evidence ?? null }] : [];
            });
            const lead = contributions[0];
            const published = Boolean(run.ponytailThreadId) && run.models.length > 0
                && group.votes.length === run.models.length && group.votes.every((v) => v.decision === "agree");
            simplifications.push({ ...entry(`proposal:${index}`, {
                    title: lead?.title ?? "Proposal text unavailable", body: lead?.body ?? "", location: "", evidence: lead?.evidence ?? null,
                }, reporters, group.votes, published ? run.ponytailThreadId : null), contributions });
        }
    }
    return { unpublished, simplifications, ponytailOutcome: ponytailOutcome(run, simplifications) };
}
function categoryLabel(findings) {
    const counts = new Map();
    for (const f of findings)
        counts.set(f.agentReview.category, (counts.get(f.agentReview.category) ?? 0) + 1);
    const names = { bug: "Bugs", simplification: "Simplifications", suggestion: "Suggestions", issue: "Issues (legacy)" };
    return [...new Set([...Object.keys(names), ...counts.keys()])].filter((k) => counts.get(k))
        .map((k) => `${names[k] ?? k}: ${counts.get(k)}`).join(" · ");
}
function runCost(run) {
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
    const runs = [...recorded].reverse().map((run) => {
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
