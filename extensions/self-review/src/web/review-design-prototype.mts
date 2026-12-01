// Throwaway variants on Agent reviews, gated by the explicit ?variant= preview URL.
import type { AgentReviewRun } from "../../types/review.js";
import type { DesignFinding, DesignState, ReviewDesignView } from "./review-design-prototype-view.mjs";
import { CRITICALITY_LABELS, REVIEW_DESIGNS } from "./review-design-prototype-view.mjs";

interface Rendering {
    esc(text: unknown): string;
    md(text: string): string;
    duration(ms: number): string;
    credits(nano: number): string;
    status(run: AgentReviewRun): string;
    current(): string;
}

const names = { dense: "D · Dense run", brief: "A · Outcome brief", workbench: "B · File workbench", scorecard: "C · Review scorecard", current: "Current view" };

export function reviewDesignHtml(view: ReviewDesignView | null, state: DesignState, h: Rendering): string {
    const e = h.esc;
    const button = (label: string, action: string, value: string, selected = false, extra = "") =>
        `<button type="button" data-action="design-${action}" data-value="${e(value)}" aria-pressed="${selected}" ${extra}>${e(label)}</button>`;
    const switcher = `<nav class="rd-switcher" aria-label="Review design comparison">`
        + button("←", "cycle", "-1", false, 'aria-label="Previous design"')
        + `<span class="rd-prototype-label">Design lab</span>`
        + REVIEW_DESIGNS.map((v) => button(names[v], "variant", v, state.variant === v)).join("")
        + button("→", "cycle", "1", false, 'aria-label="Next design"')
        + `</nav>`;
    if (!view) return `<div class="rd-lab"><h2>Review design lab</h2><p>No review runs to display. These previews never start a review.</p>${switcher}</div>`;
    const v = view;
    const count = v.findings.length;
    const cost = v.selectedRun.cost;
    const duration = v.selectedRun.durationMs === null ? "Not recorded" : h.duration(v.selectedRun.durationMs);
    const credit = cost.amount === null ? "Not recorded" : h.credits(cost.amount);
    const rating = !v.complete ? "Not final" : v.rated ? `${v.useful}/${v.rated} useful` : "Not rated";
    const simplification = !v.hasPonytail ? "Not run" : v.opportunityCount ? `${v.opportunityCount} agreed` : v.selectedRun.ponytailOutcome ?? "No result";
    const meta = `<div class="rd-meta"><span class="rd-run-state">${e(v.run.state)}</span>`
        + `<span>Reviewed ${e(v.run.revisionId)}${v.older ? " · earlier code" : ""}</span>`
        + `<span>${e(duration)} elapsed</span><span>${e(credit)} AI credits${cost.label.includes("partial") ? " (partial)" : ""}</span>`
        + `<span>Tokens not recorded</span></div>`;
    const selectRun = `<label class="rd-run-picker">Review <select data-design-run aria-label="Review run">`
        + v.runs.map((r) => `<option value="${e(r.id)}"${r.id === v.run.runId ? " selected" : ""}>${e(r.label)}</option>`).join("") + `</select></label>`;
    const intro = `<header class="rd-lab-heading"><div><span class="rd-eyebrow">READ-ONLY DESIGN EXPLORATION</span>`
        + `<h2>${e(names[state.variant])}</h2></div>${selectRun}</header>`;
    const tabs = () => `<nav class="rd-tabs" aria-label="Review information">`
        + ([["findings", `Findings · ${count}`], ["simplifications", "Simplification"], ["models", "Models & usage"], ["audit", "Review log"]] as const)
            .map(([tab, label]) => button(label, "tab", tab, state.tab === tab)).join("") + `</nav>`;
    const filters = () => `<div class="rd-filters"><nav aria-label="Finding filters">`
        + button(`All · ${count}`, "filter", "all", state.filter === "all")
        + button(`Open · ${v.open}`, "filter", "open", state.filter === "open")
        + button(`Fix reported · ${v.reported}`, "filter", "reported", state.filter === "reported") + `</nav>`
        + (state.model ? `<span>By ${e(state.model)} ${button("Clear", "model", "")}</span>` : "")
        + `<span class="rd-subtle">${v.filtered.length} shown</span></div>`;
    const badge = (f: DesignFinding) => `<span class="rd-severity" data-severity="${e(f.severity)}" title="Merge priority: whether this needs to be addressed before merge">${e(f.severityLabel)}</span>`;
    const info = new Map(v.models.map((m) => [m.model, m]));
    const chip = (model: string, verb = "Proposed by") => {
        const m = info.get(model);
        return `<span class="rd-chip" data-m="${m?.index ?? -1}" title="${e(`${verb} ${model}`)}">${e(m?.short ?? model)}</span>`;
    };
    const tag = (text: string, title: string, level = "") => `<span class="rd-tag"${level ? ` data-level="${e(level)}"` : ""} title="${e(title)}">${e(text)}</span>`;
    const confidenceTag = (f: DesignFinding) => tag(
        f.confidence === "unknown" ? f.assessmentLabel : `${f.confidence[0]!.toUpperCase()}${f.confidence.slice(1)} confidence${f.voters ? ` · ${f.agree}/${f.voters} agree` : ""}`,
        f.confidenceNote, f.confidence);
    const categoryTag = (f: DesignFinding) => tag(f.category, `Category: ${f.category}`);
    const criticalityTag = (f: DesignFinding, unrated = false) => f.criticality
        ? `<span class="rd-tag" data-criticality="${e(f.criticality)}" title="${e(f.criticalityNote)}">Criticality: ${e(CRITICALITY_LABELS[f.criticality])}</span>`
        : unrated ? `<span class="rd-tag" data-criticality="unrated" title="${e(f.criticalityNote)}">Criticality not rated</span>` : "";
    const issueRow = (f: DesignFinding) => `<button type="button" class="rd-issue${f.id === v.selected?.id ? " is-selected" : ""}" data-action="design-select" data-value="${e(f.id)}" aria-expanded="${f.id === v.selected?.id}">`
        + `<span class="rd-issue-top">${badge(f)}<span class="rd-disposition">${e(f.disposition)}</span></span>`
        + `<strong class="rd-issue-title">${e(f.title)}</strong>`
        + `<span class="rd-path">${e(f.location)}</span>`
        + `</button>`;
    const issueDetail = (f: DesignFinding) => `<section class="rd-detail" aria-label="Finding detail">`
        + `<div class="rd-detail-top">${badge(f)}${categoryTag(f)}${criticalityTag(f, true)}${confidenceTag(f)}<span class="rd-disposition">${e(f.disposition)}</span>`
        + button(state.variant === "workbench" ? "Back to findings" : "Close", "select", "", false, 'class="rd-close"') + `</div>`
        + `<h3>${e(f.title)}</h3><p class="rd-path">${e(f.location)} · ${e(f.revision)}</p>`
        + `<section><h4>Problem</h4>${h.md(f.body)}</section>`
        + `<section class="rd-code"><h4>${e(f.codeLabel)} <span>${e(f.revision)}</span></h4>`
        + (f.code ? `<pre tabindex="0" aria-label="Code at reviewed revision"><code>${e(f.code)}</code></pre>`
            + (f.codeTruncated ? `<p class="rd-subtle">First 24 saved lines shown.</p>` : "")
            : `<p class="rd-subtle">No code excerpt was saved for this finding.</p>`) + `</section>`
        + `<section class="rd-fix"><h4>${f.fix ? "Fix reported" : "Fix"}</h4>`
        + (f.fix ? h.md(f.fix.body) + (f.fix.verification ? `<details data-history-key="rd-checks:${e(f.id)}"><summary>Verification reported</summary>${h.md(f.fix.verification)}</details>`
            : `<p class="rd-subtle">No verification notes accompanied this change report.</p>`)
            : `<p>No implementation report is recorded.${f.thread.agentReview?.triage?.decision === "fix" ? " Marked for fixing, not yet reported changed." : ""}</p>`)
        + `<p class="rd-subtle">This is the stored response, not a newly verified patch. The reviewed code above may precede the fix.</p></section>`
        + `<details class="rd-audit" data-history-key="rd-evidence:${e(f.id)}"><summary>Evidence & attribution</summary>`
        + `<p>Originally proposed by ${f.contributors.length ? f.contributors.map((m) => chip(m)).join(" ") : "an unrecorded reviewer"}.</p>`
        + (f.thread.agentReview?.evidence ? `<dl>${Object.entries(f.thread.agentReview.evidence).map(([k, val]) => `<dt>${e(k)}</dt><dd>${h.md(val)}</dd>`).join("")}</dl>` : "")
        + (f.thread.agentReview?.votes ?? []).map((vote) => `<details><summary>${e(vote.model)} · ${e(vote.decision)}${vote.severity ? ` · ${e(vote.severity)}` : ""}${vote.criticality ? ` · criticality: ${e(vote.criticality)}` : vote.criticality === null ? " · criticality not rated" : ""}</summary>`
            + `<p>${e(vote.rationale)}</p><p>${e(vote.discussion)}</p></details>`).join("")
        + `</details></section>`;
    const empty = `<div class="rd-empty"><h3>${state.filter === "open" ? "No open finding threads" : "No matching findings"}</h3>`
        + `<p>${v.complete ? "Choose All to inspect the review's findings and fix reports." : "This run has not completed. No findings does not mean no problems."}</p>`
        + button("Show all findings", "filter", "all") + `</div>`;
    const issues = () => filters() + `<div class="rd-issues">${v.filtered.length ? v.filtered.map((f) => issueRow(f)
        + (f.id === v.selected?.id ? issueDetail(f) : "")).join("") : empty}</div>`;
    const metric = (value: string, label: string, note: string, target: string, action = "tab") =>
        `<button class="rd-metric" data-action="design-${action}" data-value="${e(target)}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(note)}</small></button>`;
    const metrics = () => `<div class="rd-metrics">`
        + metric(`${count} found · ${v.open} open`, "Issues", `${v.reported} fixes reported`, "findings")
        + metric(rating, "Usefulness", v.humanRated ? `${v.humanRated} human ratings included` : "Agent assessments · no human votes", "models")
        + metric(simplification, "Simplification opportunities", "Code reduction not measured", "simplifications")
        + `</div>`;
    const models = () => `<section class="rd-models"><h3>Who contributed?</h3><p class="rd-subtle">Discovery, not votes. Shared findings count once in the review total and appear for each contributor.</p>`
        + `<div class="rd-table-scroll"><table><thead><tr><th>Model</th><th>Proposed</th><th>Only this model</th><th>Shared</th><th>Fix reports</th><th>Simplifications</th><th>Time</th><th>AI credits</th></tr></thead><tbody>`
        + v.models.map((m) => `<tr><th>${button(m.model, "model", m.model, state.model === m.model)}</th><td>${m.proposals ?? "—"}</td>`
            + `<td>${m.sole}</td><td>${m.shared}</td><td>${m.reported}</td><td>${m.opportunities}</td>`
            + `<td title="${e(m.timeLabel)}">${m.ms === null ? "—" : e(h.duration(m.ms))}</td>`
            + `<td>${m.credits === null ? "—" : e(h.credits(m.credits))}${m.partial ? " partial" : ""}</td></tr>`).join("")
        + `</tbody></table></div><p class="rd-subtle">“Only this model” means sole recorded proposer, not proof the others could never find it. Missing historical proposals are —, not zero.</p>`
        + `<details class="rd-audit"><summary>Usefulness and billing definitions</summary><p>${e(v.ratingSource)}</p>`
        + `<p>Fix reports are attached to the model's discoveries; they do not mean the reviewing model implemented the fix.</p>`
        + `<p>Human votes take precedence over agent fix/skip assessments. Agreement is not a usefulness rating.</p><p>${e(cost.detail)}</p>`
        + `<p>Run total: ${e(credit)} AI credits${cost.label.includes("partial") ? " (partial)" : ""}. Reviewer rows exclude root and consensus sessions. Tokens are not in the stored usage record and cannot be inferred from credits.</p></details></section>`;
    const simplifications = () => `<section><div class="rd-section-intro"><h3>What got simpler?</h3><p>${v.hasPonytail ? `${e(simplification)}. These are opportunities, not measured improvements.` : "Ponytail was not selected or no participation was recorded."}</p></div>`
        + `<div class="rd-simplification-state"><strong>Impact not measured</strong><p>No before/after code-size or complexity measurement is recorded. A percentage here would imply evidence we do not have.</p></div>`
        + v.selectedRun.simplifications.map((s) => `<details class="rd-opportunity" data-history-key="rd-pony:${e(v.run.runId)}:${e(s.key)}"><summary>`
            + `<span class="rd-severity">${s.threadId ? "Agreed" : "Not published"}</span> ${e(s.title)}</summary>`
            + `<h4>Expected benefit</h4>${h.md(s.body)}<p class="rd-subtle">Proposed by ${e(s.reporters.join(", "))}. Implementation is not linked to this opportunity.</p>`
            + (s.evidence ? `<details><summary>Evidence</summary>${Object.entries(s.evidence).map(([k, val]) => `<h4>${e(k)}</h4>${h.md(val)}`).join("")}</details>` : "") + `</details>`).join("")
        + (v.opportunityTotal ? `<details class="rd-audit"><summary>Proposal agreement yield</summary><p>${v.opportunityCount}/${v.opportunityTotal} distinct evaluated opportunities agreed (${Math.round(v.opportunityCount / v.opportunityTotal * 100)}%). This measures agreement, not percentage of code simplified.</p></details>` : "")
        + `</section>`;
    const auditBody = () => v.models.map((m) => `<details data-history-key="rd-coverage:${e(v.run.runId)}:${e(m.model)}"><summary>${e(m.model)} · Coverage & verification${m.failed ? " · failed" : ""}</summary>`
            + h.md(m.summary) + `</details>`).join("")
        + `<details data-history-key="rd-unpublished:${e(v.run.runId)}"><summary>Not published · ${v.selectedRun.unpublished.length} finding groups</summary>`
        + v.selectedRun.unpublished.map((s) => `<details><summary>${e(s.title)}</summary>${h.md(s.body)}`
            + `<p class="rd-subtle">Proposed by ${s.reporters.map((m) => chip(m)).join(" ")}</p>`
            + s.votes.map((vote) => `<p><strong>${e(vote.model)} · ${e(vote.decision)}</strong> ${e(vote.rationale)}</p>`).join("") + `</details>`).join("") + `</details>`
        + `<details><summary>Scope, guidance & provenance</summary><p>Reviewed ${e(v.run.revisionId)}${v.older ? ", an earlier diff. This is not a new review of the current checkout." : "."}</p>`
        + `<p>${e(v.run.intent || "No additional guidance recorded.")}</p><p>Run ${e(v.run.runId)}</p><p>State: ${e(v.run.state)}</p>`
        + `<p>${e((v.run.skills ?? []).map((s) => s.name).join(", "))}</p></details>`
        + `<details><summary>Metric definitions & raw outcome counts</summary><p>${count} published findings; ${v.open} open; ${v.resolved} resolved threads; ${v.reported} change reports; ${v.reportWithChecks} with verification notes.</p>`
        + `<p>${e(v.ratingSource)}</p><p>Resolution, a reported change, and an independently verified fix are different facts. These views do not independently verify fixes.</p></details>`;
    const audit = () => `<section class="rd-audit-list"><h3>Review log</h3><p class="rd-subtle">Supporting records, not the review's primary output.</p>${auditBody()}</section>`;
    const tabContent = () => state.tab === "findings" ? issues() : state.tab === "models" ? models() : state.tab === "simplifications" ? simplifications() : audit();
    const dense = () => {
        const head = `<section class="rd-dense-head" aria-label="Review summary">`
            + `<strong class="rd-run-state" data-state="${e(v.run.state)}">${e(h.status(v.run))}</strong>`
            + `<span class="rd-pill" title="Active comments / all findings this run published">${e(v.selectedRun.countLabel)}</span>`
            + (v.selectedRun.categoryLabel ? `<span>${e(v.selectedRun.categoryLabel)}</span>` : "")
            + v.severityCounts.map((s) => `<span class="rd-sevcount" data-severity="${e(s.severity)}" title="Findings with this merge priority after consensus">${s.count} ${e(s.label)}</span>`).join("")
            + (v.criticalityCounts.length ? `<span class="rd-critcounts" title="Consequence if left unfixed: the median reviewer rating. Separate from merge priority and confidence.">Criticality: `
                + v.criticalityCounts.map((c) => `<span data-criticality="${e(c.level ?? "unrated")}">${c.level || v.criticalityCounts.length > 1 ? `${c.count} ` : ""}${e(c.level ? c.label : c.label.toLowerCase())}</span>`).join(" · ") + `</span>` : "")
            + (v.hasPonytail ? `<span title="${e(v.reduction.detail)}">Simplification: ${e(v.reduction.label)}</span>` : "")
            + `<span title="${e(cost.detail)}">${e(cost.label)}${cost.amount === null ? "" : `: ${e(credit)}`}</span>`
            + `<span title="Wall-clock time from the request until the run finished">Duration: ${e(duration)}</span></section>`;
        const maxMs = Math.max(0, ...v.models.map((m) => m.ms ?? 0));
        const maxCredits = Math.max(0, ...v.models.map((m) => m.credits ?? 0));
        const seg = (n: number, total: number, kind: string, label: string) => n > 0 && total > 0
            ? `<i data-kind="${kind}" style="width:${(100 * n / total).toFixed(1)}%" title="${e(`${n} ${label}`)}"></i>` : "";
        const meter = (value: number | null, max: number) => value !== null && max > 0 ? `<span class="rd-meter" aria-hidden="true"><i style="width:${(100 * value / max).toFixed(1)}%"></i></span>` : "";
        const time = (ms: number | null, title: string, bar = 0) => ms === null ? "—" : `<span title="${e(title)}">${e(h.duration(ms))}</span>${meter(ms, bar)}`;
        const money = (nano: number | null, partial: boolean, bar = 0) => nano === null ? "—" : `${e(h.credits(nano))}${partial ? " <small>partial</small>" : ""}${meter(nano, bar)}`;
        const modelRows = v.models.map((m) => {
            const total = m.proposals ?? m.published;
            const split = m.reviewMs !== null ? `Review ${h.duration(m.reviewMs)} · discussion and voting ${h.duration(m.laterMs ?? 0)}. Idle time is not counted.` : m.timeLabel;
            const usefulTitle = `${m.useful} useful · ${m.notUseful} not useful · ${m.unrated} not rated`
                + (m.rejected ? ` · ${m.rejected} not kept by consensus` : "") + `, of ${total} ${m.proposals === null ? "published (proposals not recorded)" : "proposed"}. Uses fix/skip assessments until a human votes.`;
            return `<tr class="${state.model === m.model ? "is-filtered" : ""}"><th scope="row"><button type="button" class="rd-model-btn" data-action="design-model" data-value="${e(state.model === m.model ? "" : m.model)}" aria-pressed="${state.model === m.model}" `
                    + `title="${e(`${m.model}. Click to show only its findings.`)}" aria-label="${e(`Filter findings by ${m.model}`)}"><span class="rd-chip" data-m="${m.index}">${e(m.short)}</span></button></th>`
                + `<td>${m.proposals ?? "—"}</td><td>${m.published}</td>`
                + `<td title="${e(usefulTitle)}">${m.published || m.proposals ? `<strong>${m.useful}/${m.published}</strong>` : "—"}<span class="rd-bar" aria-hidden="true">`
                + seg(m.useful, total, "useful", "useful") + seg(m.notUseful, total, "not-useful", "not useful") + seg(m.unrated, total, "unrated", "not rated")
                + seg(m.rejected ?? 0, total, "rejected", "not kept by consensus") + `</span></td>`
                + `<td class="rd-opt" title="Findings only this model proposed. It does not prove the others could never find them.">${m.sole}</td><td class="rd-opt">${m.opportunities}</td>`
                + `<td>${time(m.ms, split, maxMs)}</td><td>${money(m.credits, m.partial, maxCredits)}</td></tr>`;
        }).join("");
        const consensus = v.coordination.find((c) => c.role === "consensus");
        const root = v.coordination.find((c) => c.role === "root");
        const funnel = v.groupTotal === null ? "No consensus record saved"
            : `${v.proposalTotal === null ? "" : `${v.proposalTotal} proposals → `}${v.groupTotal} distinct → ${count} kept`;
        const joinRow = (label: string, note: string, row: typeof consensus, title: string) => row?.present
            ? `<tr class="rd-join"><th scope="row" title="${e(title)}">${e(label)}</th><td colspan="3" class="rd-note">${e(note)}</td><td class="rd-opt"></td><td class="rd-opt"></td><td>${time(row.ms, "Working time, idle time not counted")}</td><td>${money(row.credits, row.partial)}</td></tr>` : "";
        const total = `<tr class="rd-total"><th scope="row">Total</th><td>${v.proposalTotal ?? "—"}</td><td>${count}</td>`
            + `<td title="Distinct findings rated useful out of those published">${v.rated ? `<strong>${v.useful}/${count}</strong>` : "—"}</td><td class="rd-opt"></td><td class="rd-opt">${v.opportunityCount}</td>`
            + `<td title="Wall-clock time; reviewers ran in parallel, so rows do not add up to it.">${v.selectedRun.durationMs === null ? "—" : e(h.duration(v.selectedRun.durationMs))}</td>`
            + `<td>${cost.amount === null ? "—" : e(credit)}</td></tr>`;
        const models = `<section class="rd-dense-models rd-models" aria-label="Model comparison"><div class="rd-table-scroll"><table class="rd-mtable"><thead><tr>`
            + `<th>Model</th><th title="Candidate findings this model reported before consensus">Proposed</th><th title="Proposals kept as published findings after consensus">Kept</th>`
            + `<th title="Kept findings rated useful, with the share of this model's proposals">Useful</th><th class="rd-opt" title="Findings only this model proposed">Only this</th><th class="rd-opt" title="Agreed simplifications this model proposed">Simpl.</th>`
            + `<th title="Working time per reviewer sub-session; they ran in parallel">Time</th><th title="Billing; tokens are not recorded">AI credits</th></tr></thead><tbody>`
            + modelRows
            + joinRow("Consensus", funnel, consensus, "Groups the proposals, runs the discussion and votes, decides fix, skip, or ask")
            + joinRow("Root", "Starts the sub-sessions and records results", root, "Coordinates the reviewer and consensus sub-sessions")
            + total + `</tbody></table></div>`
            + `<p class="rd-subtle">Tokens are not recorded; AI credits are the billing unit. Rows are working time and credits per sub-session. Reviewers ran in parallel, so time does not add up.</p></section>`;
        const row = (f: DesignFinding) => `<button type="button" class="rd-issue${f.id === v.selected?.id ? " is-selected" : ""}" data-action="design-select" data-value="${e(f.id)}" aria-expanded="${f.id === v.selected?.id}">`
            + `<span class="rd-issue-top"><span class="rd-tags">${badge(f)}${categoryTag(f)}${criticalityTag(f)}${confidenceTag(f)}${f.contributors.map((m) => chip(m)).join("")}</span>`
            + `<span class="rd-disposition">${e(f.disposition)}</span></span>`
            + `<strong class="rd-issue-title">${e(f.title)}</strong><span class="rd-path">${e(f.location)}</span></button>`;
        const findings = `<section class="rd-dense-findings" aria-label="Findings">${filters()}`
            + (v.filtered.length ? v.severityGroups.map((g) => `<section class="rd-sev-group" data-severity="${e(g.severity)}"><h3>${e(g.label)} · ${g.entries.length}</h3>`
                + g.entries.map((f) => row(f) + (f.id === v.selected?.id ? issueDetail(f) : "")).join("") + `</section>`).join("") : empty) + `</section>`;
        const simplifications = v.hasPonytail ? `<section class="rd-dense-simplify" aria-label="Simplification"><h3>Simplification · ${e(simplification)}</h3>`
            + `<p class="rd-subtle">${e(v.reduction.label)}. ${e(v.reduction.detail)}</p>`
            + (v.selectedRun.simplifications.length ? v.selectedRun.simplifications.map((s) => `<details class="rd-opportunity" data-history-key="rd-pony:${e(v.run.runId)}:${e(s.key)}"><summary>`
                + `<span class="rd-severity">${s.threadId ? "Agreed" : "Not published"}</span> ${e(s.title)} ${s.reporters.map((m) => chip(m)).join("")}</summary>`
                + `<h4>Expected benefit</h4>${h.md(s.body)}`
                + (s.evidence ? `<details><summary>Evidence</summary>${Object.entries(s.evidence).map(([k, val]) => `<h4>${e(k)}</h4>${h.md(val)}`).join("")}</details>` : "")
                + s.votes.map((vote) => `<p><strong>${e(info.get(vote.model)?.short ?? vote.model)} · ${e(vote.decision)}</strong> ${e(vote.rationale)}</p>`).join("") + `</details>`).join("")
                : `<p class="rd-subtle">No simplification proposals were recorded.</p>`) + `</section>` : "";
        const definitions = `<details><summary>Column and badge definitions</summary>`
            + `<p><strong>Proposed</strong> is what the model reported before consensus; <strong>Kept</strong> is what consensus published. <strong>Useful</strong> counts kept findings rated useful (your vote, else fix/skip from the discussion). `
            + `The bar is useful, not useful, not rated and not kept, as shares of proposals.</p>`
            + `<p><strong>Criticality</strong> rates the consequence if the finding is real and left unfixed: <strong>Critical</strong> for security exposure, data loss or corruption; <strong>High</strong> for a core workflow broken or silently wrong; <strong>Medium</strong> for a wrong result or disrupted workflow with a workaround; <strong>Low</strong> for minor friction or upkeep. It is the median of the reviewers' ratings, using the less critical level for an even split. If any rating is missing or unknown, the finding is not rated and shows no badge. Findings are sorted by criticality within each merge priority. <strong>Required / Optional</strong> is merge priority. <strong>Confidence</strong> is derived from the assessment and agreement, not the size of the consequence.</p>`
            + `<p>Time is the working time of each sub-session: review, then discussion and voting. Tokens are not recorded.</p></details>`;
        const log = `<details class="rd-log rd-audit-list" data-history-key="rd-log:${e(v.run.runId)}"><summary>Review log · coverage and verification, not published, provenance</summary>${auditBody()}${definitions}</details>`;
        return `<section class="rd-dense">${head}${models}${findings}${simplifications}${log}</section>`;
    };
    let body: string;
    if (state.variant === "dense") body = dense();
    else if (state.variant === "brief") {
        body = `<section class="rd-brief"><header class="rd-brief-outcome"><span class="rd-eyebrow">THE RESULT</span><h1>${e(v.outcome)}</h1>`
            + `<p>${e(v.note)}</p>${meta}</header>${metrics()}${tabs()}${tabContent()}</section>`;
    } else if (state.variant === "workbench") {
        body = `<section class="rd-workbench"><div class="rd-workbench-ribbon"><strong>${e(v.outcome)}</strong>`
            + `<span>${count} findings · ${e(rating)} · Simplification: ${e(simplification)}</span></div>${meta}${tabs()}`
            + (state.tab === "findings" ? filters() + `<div class="rd-workspace${state.selected ? " has-selection" : ""}"><nav class="rd-file-list" aria-label="Findings by file">`
                + (v.files.length ? v.files.map(({ file, entries }) => `<section><h3 class="rd-file-heading">${e(file)}<small>${entries.length}</small></h3>`
                    + entries.map((f) => issueRow(f)).join("") + `</section>`).join("") : empty)
                + `</nav><div class="rd-inspector">${v.selected ? issueDetail(v.selected) : `<p class="rd-empty">Select a finding to inspect the reviewed code and fix.</p>`}</div></div>`
                : tabContent()) + `</section>`;
    } else if (state.variant === "scorecard") {
        body = `<section class="rd-scorecard"><header><span class="rd-eyebrow">WAS THE REVIEW WORTH IT?</span><h1>${e(v.outcome)}</h1>${meta}</header>`
            + `<div class="rd-score-grid"><section class="rd-score-summary"><h3>Issues → outcomes</h3>`
            + `<div class="rd-funnel">${metric(String(count), "Found", "Distinct published findings", "all", "filter")}`
            + metric(String(v.reported), "Fixes reported", `${v.reportWithChecks} with verification notes`, "reported", "filter")
            + metric(String(v.open), "Still open", "Thread status", "open", "filter") + `</div>`
            + `<p class="rd-subtle">${e(v.note)}</p></section>`
            + `<section class="rd-score-rating"><h3>Usefulness</h3><strong class="rd-big-number">${v.ratingPercent === null ? "—" : `${v.ratingPercent}%`}</strong>`
            + `<p>${e(rating)}</p><p class="rd-subtle">${e(v.ratingSource)}</p><p class="rd-subtle">Rated findings only; not an independently measured correctness score.</p></section></div>`
            + `<div class="rd-score-bottom"><section><h3>Simplification</h3><strong>${e(simplification)}</strong><p>Actual reduction: not measured</p>`
            + button("Explore opportunities", "tab", "simplifications") + `</section><section><h3>Time & cost</h3><strong>${e(duration)} elapsed · ${e(credit)} AI credits${cost.label.includes("partial") ? " (partial)" : ""}</strong>`
            + `<p>Input / output / cached tokens: not recorded</p>${button("Inspect usage", "tab", "models")}</section></div>`
            + models() + `<hr>${tabs()}${state.tab === "models" ? `<p class="rd-subtle">Contribution and usage are shown above.</p>` : tabContent()}</section>`;
    } else body = `<p class="rd-subtle">Current layout, preserved for comparison. Changes and agent actions are disabled inside this preview.</p>${h.current()}`;
    return `<div class="rd-lab" data-design="${state.variant}">${intro}${body}<footer class="rd-footnote">Prototype · real stored data · no agents or fixes run from this view</footer>${switcher}</div>`;
}
