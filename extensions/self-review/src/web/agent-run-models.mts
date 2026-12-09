import type { AgentRunDetail, AgentRunState } from "./agent-run-view.mjs";

type Model = AgentRunDetail["models"][number];
type Coordination = AgentRunDetail["coordination"][number];
type SessionRole = Coordination["role"];
type Activity = { phase: string; status: string; detail: string };

type ModelRow = Pick<Model,
    "model" | "index" | "proposals" | "published" | "useful" | "notUseful" | "unrated" | "rejected"
    | "voteOnly" | "opportunities" | "ms" | "reviewMs" | "laterMs" | "reportMs" | "credits" | "partial">;
type CoordinationRow = Pick<Coordination, "role" | "ms" | "credits" | "partial" | "present">;

export interface AgentRunModelsData {
    active: boolean;
    complete: boolean;
    decided: boolean;
    models: ModelRow[];
    coordination: CoordinationRow[];
    groupTotal: number | null;
    proposalTotal: number | null;
    findings: readonly unknown[];
    selectedRun: {
        run: Pick<AgentRunDetail["run"], "runId">;
        cost: AgentRunDetail["selectedRun"]["cost"];
        durationMs: number | null;
    };
    rated: number;
    useful: number;
    opportunityCount: number;
}

export interface AgentRunModelsHelpers {
    escape(value: unknown): string;
    formatDuration(ms: number): string;
    formatCredits(nanoAiu: number): string;
    modelActivity(model: string): Activity | null;
    sessionRoleActivity(role: SessionRole): Activity | null;
}

export function setAgentRunModel(state: Pick<AgentRunState, "model" | "filter" | "selected">, model: string): void {
    state.model = model;
    state.filter = "all";
    state.selected = "";
}

export function agentRunModelsHtml(d: AgentRunModelsData, modelFilter: string, helpers: AgentRunModelsHelpers): string {
    const { escape: esc, formatDuration, formatCredits } = helpers;
    const maxMs = Math.max(0, ...d.models.map((m) => m.ms ?? 0));
    const maxCredits = Math.max(0, ...d.models.map((m) => m.credits ?? 0));
    const seg = (n: number, total: number, kind: string, label: string) => n > 0 && total > 0
        ? `<i data-kind="${kind}" style="width:${(100 * n / total).toFixed(1)}%" title="${esc(`${n} ${label}`)}"></i>` : "";
    const meter = (value: number | null, max: number) => value !== null && max > 0
        ? `<span class="ar-meter" aria-hidden="true"><i style="width:${(100 * value / max).toFixed(1)}%"></i></span>` : "";
    const time = (ms: number | null, title: string, max = 0) => ms === null ? "—" : `<span title="${esc(title)}">${esc(formatDuration(ms))}</span>${meter(ms, max)}`;
    const money = (nano: number | null, partial: boolean, max = 0) => nano === null ? "Cost unavailable"
        : `${esc(formatCredits(nano))}${partial ? " <small>partial</small>" : ""}${meter(nano, max)}`;
    const status = (activity: Activity | null) => activity
        ? `<small class="ar-model-status" data-phase="${activity.phase}" title="${esc(activity.detail)}">${esc(activity.status)}</small>` : "";
    const rows = d.models.map((m) => {
        const total = m.proposals ?? m.published ?? 0;
        const filtered = modelFilter === m.model;
        const split = `Review ${formatDuration(m.reviewMs ?? 0)} · discussion and voting ${formatDuration(m.laterMs ?? 0)}${d.active ? " so far" : ""}. Idle time is not counted.`;
        const voteLabel = m.voteOnly === null ? "Vote-only: unknown" : `${m.voteOnly.length} vote-only`;
        const votes = m.voteOnly?.length
            ? `<details data-history-key="${esc(`ar-votes:${d.selectedRun.run.runId}:${m.model}`)}"><summary>${voteLabel}</summary>`
                + m.voteOnly.map((f) => `<button type="button" class="link" data-run="${esc(d.selectedRun.run.runId)}" data-model="${esc(m.model)}" data-action="agent-run-show" data-value="${esc(f.id)}">${esc(f.title)}</button>`).join("")
                + `</details>` : `<span>${voteLabel}</span>`;
        const contribution = `<div class="ar-contribution"><span>${m.proposals === null ? "Proposed: unknown" : `${m.proposals} proposed`} · `
            + `${m.published === null ? "Published: unknown" : `${m.published} published`}</span>${votes}</div>`;
        const usefulTitle = !d.decided ? "Not rated yet: consensus has not decided which proposals to keep."
            : m.published === null ? "Published contributions are not fully recorded for this model."
            : `${m.useful} useful · ${m.notUseful} not useful · ${m.unrated} not rated`
            + (m.rejected ? ` · ${m.rejected} not kept by consensus` : "")
            + `, of ${total} ${m.proposals === null ? "published (proposals not recorded)" : "proposed"}. Uses fix/skip assessments until a human votes.`;
        return `<tr class="${filtered ? "is-filtered" : ""}" data-model="${esc(m.model)}"><th scope="row">`
            + `<button type="button" class="ar-model-btn" data-action="agent-run-model" data-value="${esc(filtered ? "" : m.model)}" aria-pressed="${filtered}" `
            + `title="${esc(`${m.model}. Click to show only its findings.`)}" aria-label="${esc(`Filter findings by ${m.model}`)}"><span class="ar-chip" data-m="${m.index}">${esc(m.model)}</span></button>`
            + status(d.complete ? null : helpers.modelActivity(m.model)) + (d.complete ? contribution : "") + `</th>`
            + `<td title="${esc(usefulTitle)}">${d.decided && m.published !== null ? `<strong>${m.useful}/${m.published}</strong>` : "—"}`
            + (d.decided && m.published !== null ? `<span class="ar-bar" aria-hidden="true">`
                + seg(m.useful, total, "useful", "useful") + seg(m.notUseful, total, "not-useful", "not useful") + seg(m.unrated, total, "unrated", "not rated")
                + seg(m.rejected ?? 0, total, "rejected", "not kept by consensus") + `</span>` : "") + `</td>`
            + `<td>${d.decided ? m.opportunities : "—"}</td>`
            + `<td>${m.ms !== null ? `Work: ${time(m.ms, split, maxMs)}<br>` : ""}`
            + (m.reportMs === null ? (d.complete ? "Report: unknown" : "—")
                : `Report: ${time(m.reportMs, "Elapsed from the run request to this model's initial report, including waits; not execution time.")}`)
            + `</td><td>${money(m.credits, m.partial, maxCredits)}</td></tr>`;
    }).join("");
    const funnel = d.groupTotal === null ? "No consensus record saved"
        : `${d.proposalTotal === null ? "" : `${d.proposalTotal} proposals → `}${d.groupTotal} distinct → ${d.findings.length} kept`;
    const join = (role: SessionRole, label: string, note: string, title: string) => {
        const row = d.coordination.find((c) => c.role === role);
        if (!row || (!row.present && !d.active)) return "";
        return `<tr class="ar-join" data-role="${role}"><th scope="row" title="${esc(title)}">${esc(label)}</th>`
            + `<td colspan="2" class="ar-note">${d.complete ? esc(note) : status(helpers.sessionRoleActivity(role))}</td>`
            + `<td>${time(row.ms, "Working time, idle time not counted")}</td><td>${money(row.credits, row.partial)}</td></tr>`;
    };
    const cost = d.selectedRun.cost;
    const total = `<tr class="ar-total"><th scope="row">Total</th>`
        + `<td title="Distinct findings rated useful out of those published">${d.rated ? `<strong>${d.useful}/${d.findings.length}</strong>` : "—"}</td>`
        + `<td>${d.decided ? d.opportunityCount : "—"}</td>`
        + `<td title="Wall-clock time; reviewers ran in parallel, so rows do not add up to it.">${d.selectedRun.durationMs === null ? "—" : esc(formatDuration(d.selectedRun.durationMs))}</td>`
        + `<td title="${esc(cost.detail)}">${money(cost.amount, cost.partial)}</td></tr>`;
    return `<section class="ar-dense-models" aria-label="Model comparison"><div class="ar-table-scroll"><table><thead><tr>`
        + `<th>Model</th><th title="Useful kept findings / all kept findings, including unrated findings. The bar shows shares of proposals.">Useful</th>`
        + `<th title="Agreed simplifications this model proposed">Simplifications</th>`
        + `<th title="Report: request to initial report. Work: measured sub-session time, when recorded. Total: run wall-clock time.">Time</th><th title="Billing; tokens are not recorded">AI credits</th></tr></thead><tbody>`
        + rows
        + join("consensus", "Consensus", funnel, "Groups the proposals, runs the discussion and votes, decides fix, skip, or ask")
        + join("root", "Root", "Starts the sub-sessions and records results", "Coordinates the reviewer and consensus sub-sessions")
        + total + `</tbody></table></div>`
        + `<p class="ar-subtle">Report is elapsed time from request to initial report, including waits. Work is measured sub-session time. Parallel reviewer times do not add up to the run duration.</p></section>`;
}
