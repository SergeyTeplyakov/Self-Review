// Prototype question: how should a completed agent review communicate useful outcomes without implying a quality score?
type Variant = "A" | "B" | "C";
type Assessment = "confirmed" | "pre-existing" | "rejected" | "unverified";
type Finding = {
    id: string;
    title: string;
    body: string;
    assessment: Assessment;
    severity: string;
    approved: boolean;
    resolved: boolean;
    contributions: Array<{ model: string; body: string }>;
};

const variants: Array<{ key: Variant; name: string }> = [
    { key: "A", name: "Compact outcome" },
    { key: "B", name: "Assessment context" },
    { key: "C", name: "Model details" },
];

const reviewers = [
    { name: "mai-code-2", duration: "4m 18s", tokens: "4,260", proposals: 3 },
    { name: "gpt-6.2-sol", duration: "5m 02s", tokens: "3,980", proposals: 2 },
    { name: "gpt-6.2-astra", duration: "6m 11s", tokens: "4,240", proposals: 2 },
];

const findings: Finding[] = [
    {
        id: "stop-lock",
        title: "Keep the run locked until all reviewers have stopped",
        body: "A stop request must remain blocking until reviewer work has ended and the session is idle.",
        assessment: "confirmed",
        severity: "Required",
        approved: true,
        resolved: false,
        contributions: [
            { model: "mai-code-2", body: "The active-state guard must include Stopping until the provider confirms reviewer work has ended." },
            { model: "gpt-6.2-sol", body: "A closed activity panel is only a view action; the run itself needs a stopping lifecycle." },
        ],
    },
    {
        id: "late-results",
        title: "Reject late results after stopping begins",
        body: "Existing results stay visible, but later reports must not reopen or finalize the stopped run.",
        assessment: "confirmed",
        severity: "Required",
        approved: true,
        resolved: true,
        contributions: [
            { model: "mai-code-2", body: "Reject reports and consensus submissions after the run enters Stopping." },
            { model: "gpt-6.2-astra", body: "Keep results already saved, but never accept later phases." },
        ],
    },
    {
        id: "idle-check",
        title: "Confirm the session is idle before releasing the run",
        body: "A stop acknowledgment alone is not enough while reviewer work is still in flight.",
        assessment: "confirmed",
        severity: "Required",
        approved: false,
        resolved: false,
        contributions: [
            { model: "mai-code-2", body: "Keep the run active until the session reports idle." },
        ],
    },
    {
        id: "activity-timer",
        title: "Add per-model timers to the activity panel",
        body: "The panel should show a separate elapsed-time counter for each reviewer.",
        assessment: "rejected",
        severity: "Optional",
        approved: false,
        resolved: false,
        contributions: [
            { model: "gpt-6.2-sol", body: "Track each model independently in the activity panel." },
        ],
    },
    {
        id: "stale-run",
        title: "The existing run lock already prevents overlapping reviews",
        body: "This behavior is present in the baseline and does not require a change.",
        assessment: "pre-existing",
        severity: "Informational",
        approved: false,
        resolved: false,
        contributions: [
            { model: "gpt-6.2-astra", body: "The start guard already checks for active runs." },
        ],
    },
];

const assessmentLabels: Record<Assessment, string> = {
    confirmed: "Confirmed",
    "pre-existing": "Pre-existing",
    rejected: "Rejected",
    unverified: "Unverified",
};

function findingHtml(finding: Finding): string {
    const approvalLabel = finding.approved ? "Approved for implementation" : "Not approved";
    const threadLabel = finding.resolved ? "Thread resolved" : "Thread active";
    const approveButton = finding.assessment === "confirmed"
        ? `<button data-action="approve" ${finding.approved ? "disabled" : ""}>${finding.approved ? "Approved for implementation" : "Approve for implementation"}</button>`
        : "";
    return `<article class="tree" id="finding-${finding.id}" data-finding="${finding.id}" data-approved="${finding.approved}" data-resolved="${finding.resolved}">`
        + `<div class="parent"><div class="parent-title">${finding.title}</div><div class="parent-body">${finding.body}</div>`
        + `<div class="parent-meta"><span class="pill assessment-${finding.assessment}">${assessmentLabels[finding.assessment]}</span><span class="pill">${finding.severity}</span><span class="pill ${finding.approved ? "approved" : "pending"}" data-approval>${approvalLabel}</span><span class="pill ${finding.resolved ? "resolved" : "pending"}" data-thread-status title="Thread status does not verify that a fix shipped.">${threadLabel}</span></div></div>`
        + `<details class="contributions"><summary>${finding.contributions.length} reviewer comments</summary><div class="children">${finding.contributions.map((item) =>
            `<div class="child" data-model="${item.model}"><div class="child-head"><span class="child-model">${item.model}</span></div><div class="child-body">${item.body}</div></div>`).join("")}</div></details>`
        + `<div class="finding-actions">${approveButton}<button data-action="resolve">${finding.resolved ? "Reactivate thread" : "Mark thread resolved"}</button></div>`
        + `</article>`;
}

const diff = `<section class="diff-file">
  <div class="diff-file-head"><span class="path">extensions/self-review/src/lib/agent-review.mts</span><span class="stat">+136 −38</span><button>Comment on file</button></div>
  <div class="diff">
    <div class="hunk">@@ -137,7 +137,8 @@ const errorMessage = (error: unknown) =&gt; String(</div>
    <div class="code-row"><span class="line-no">137</span><span class="line-no">137</span><span class="prefix"> </span><span>);</span></div>
    <div class="code-row del"><span class="line-no">138</span><span class="line-no"></span><span class="prefix">−</span><span>export const ACTIVE_RUN_STATES = ["sending", "queued", "running"];</span></div>
    <div class="code-row add"><span class="line-no"></span><span class="line-no">138</span><span class="prefix">+</span><span>export const ACTIVE_RUN_STATES = ["sending", "queued", "running", "stopping"];</span></div>
    <div class="code-row add"><span class="line-no"></span><span class="line-no">139</span><span class="prefix">+</span><span>const RESULT_RUN_STATES = ["sending", "queued", "running"];</span></div>
    <div class="code-row"><span class="line-no">139</span><span class="line-no">140</span><span class="prefix"> </span><span>export const FINDING_ASSESSMENTS = ["confirmed", "pre-existing", "rejected", "unverified"];</span></div>
    <div class="inline-thread">${findingHtml(findings[0]!)}</div>
    <div class="hunk">@@ -420,0 +432,8 @@</div>
    <div class="code-row add"><span class="line-no"></span><span class="line-no">432</span><span class="prefix">+</span><span>private async finishStopIfIdle(reviewId: string) {</span></div>
    <div class="code-row add"><span class="line-no"></span><span class="line-no">433</span><span class="prefix">+</span><span>    if (this.isSessionBusy()) return;</span></div>
    <div class="code-row add"><span class="line-no"></span><span class="line-no">434</span><span class="prefix">+</span><span>    const changed = await this.store.updateReview(reviewId, (review) =&gt; {</span></div>
    ${findings.slice(1).map((finding) => `<div class="inline-thread">${findingHtml(finding)}</div>`).join("")}
  </div>
</section>`;

function assessmentDetails(open: boolean): string {
    const count = (assessment: Assessment) => findings.filter((finding) => finding.assessment === assessment).length;
    const confirmedNotApproved = findings.filter((finding) => finding.assessment === "confirmed" && !finding.approved).length;
    const resolved = findings.filter((finding) => finding.resolved).length;
    return `<details class="outcome-details"${open ? " open" : ""}><summary>Assessment and thread status</summary>`
        + `<div class="outcome-grid"><div><strong>Reviewer assessment</strong><p>${count("confirmed")} confirmed · ${count("pre-existing")} pre-existing · ${count("rejected")} rejected · ${count("unverified")} unverified</p></div>`
        + `<div><strong>Your action</strong><p><span data-approved-count>2</span> approved for implementation · <span data-unapproved-confirmed>${confirmedNotApproved}</span> confirmed not approved</p></div>`
        + `<div><strong>Thread status</strong><p><span data-resolved-count>${resolved}</span> resolved · thread state does not verify a shipped fix</p></div></div></details>`;
}

function reviewerTable(): string {
    return `<div class="table-wrap"><table class="model-table"><thead><tr><th>Reviewer</th><th>Time</th><th>Tokens</th><th>Proposals</th><th>Contributed to approved findings*</th></tr></thead><tbody>${reviewers.map((reviewer) =>
        `<tr><td class="mono">${reviewer.name}</td><td>${reviewer.duration}</td><td>${reviewer.tokens}</td><td>${reviewer.proposals}</td><td data-model-approved="${reviewer.name}">${findings.filter((finding) => finding.approved && finding.contributions.some((item) => item.model === reviewer.name)).length}</td></tr>`).join("")}</tbody></table></div>`;
}

function runDetails(open: boolean): string {
    return `<details class="run-summary-details"${open ? " open" : ""}><summary>Per-model details</summary>`
        + `<p class="muted">Contributions to approved findings are non-exclusive; one finding can include comments from multiple reviewers.</p>`
        + reviewerTable() + `<p class="muted">*Distinct findings each model contributed to; counts can overlap.</p></details>`;
}

function historyDetails(): string {
    return `<details class="history-runs"><summary>Previous revision · r4 · merged PR · 1 finding approved for implementation</summary>`
        + `<p class="muted">This run remains available for its pinned revision. It is not part of the current revision’s summary.</p>`
        + `<div class="history-meta"><span>Completed · 5m 48s</span><span>9,320 tokens</span><span>4 proposals → 3 findings</span></div></details>`;
}

function summary(variant: Variant): string {
    const assessmentOpen = variant !== "A";
    const modelDetailsOpen = variant === "C";
    return `<section class="run-summary"><div class="run-summary-main"><div class="run-summary-label">Agentic review · Complete · r5</div>`
        + `<div class="run-summary-title" data-summary-title>2 of 5 findings approved for implementation</div>`
        + `<div class="run-summary-note">Approval requests implementation; it does not prove a fix shipped.</div>`
        + `<div class="summary-metrics"><span><strong>6m 11s</strong> elapsed</span><span><strong>12,480</strong> tokens</span><span><strong>7</strong> model proposals → <strong>5</strong> findings</span></div>`
        + `</div><div class="run-summary-actions"><button class="run-button" data-action="show-findings">View findings</button></div></section>`
        + assessmentDetails(assessmentOpen) + runDetails(modelDetailsOpen) + historyDetails() + diff;
}

const layouts: Record<Variant, { name: string; render: () => string }> = {
    A: { name: "Compact outcome", render: () => summary("A") },
    B: { name: "Assessment context", render: () => summary("B") },
    C: { name: "Model details", render: () => summary("C") },
};

function isEditable(target: EventTarget | null): boolean {
    return target instanceof HTMLElement
        && (target.isContentEditable || target.matches("input, textarea, select, [contenteditable='true']"));
}

function selectedVariant(): Variant {
    const value = new URL(location.href).searchParams.get("variant");
    return value === "B" || value === "C" ? value : "A";
}

function show(variant: Variant): void {
    const selected = layouts[variant];
    document.body.className = `layout-${variant.toLowerCase()}`;
    const content = document.querySelector<HTMLElement>("#prototype-content");
    const label = document.querySelector<HTMLElement>("#variant-label");
    if (content) content.innerHTML = selected.render();
    if (label) label.innerHTML = `<strong>${variant} · ${selected.name}</strong><span>← / → to compare</span>`;
    const url = new URL(location.href);
    url.searchParams.set("variant", variant);
    history.replaceState(null, "", url);
}

function cycle(offset: number): void {
    const currentIndex = variants.findIndex((variant) => variant.key === selectedVariant());
    const next = variants[(currentIndex + offset + variants.length) % variants.length];
    if (next) show(next.key);
}

function updateSummary(): void {
    const currentFindings = Array.from(document.querySelectorAll<HTMLElement>("[data-finding]"));
    const approvedCount = currentFindings.filter((finding) => finding.dataset.approved === "true").length;
    const confirmedNotApproved = currentFindings.filter((finding) =>
        finding.querySelector(".assessment-confirmed") && finding.dataset.approved !== "true").length;
    const resolvedCount = currentFindings.filter((finding) => finding.dataset.resolved === "true").length;
    const title = document.querySelector<HTMLElement>("[data-summary-title]");
    if (title) title.textContent = currentFindings.length
        ? `${approvedCount} of ${currentFindings.length} findings approved for implementation`
        : "No findings reported";
    document.querySelectorAll<HTMLElement>("[data-approved-count]").forEach((item) => { item.textContent = String(approvedCount); });
    document.querySelectorAll<HTMLElement>("[data-unapproved-confirmed]").forEach((item) => { item.textContent = String(confirmedNotApproved); });
    document.querySelectorAll<HTMLElement>("[data-resolved-count]").forEach((item) => { item.textContent = String(resolvedCount); });
    for (const reviewer of reviewers) {
        const accepted = currentFindings.filter((finding) => finding.dataset.approved === "true"
            && finding.querySelector(`[data-model="${reviewer.name}"]`)).length;
        const cell = document.querySelector<HTMLElement>(`[data-model-approved="${reviewer.name}"]`);
        if (cell) cell.textContent = String(accepted);
    }
}

document.querySelector("#previous")?.addEventListener("click", () => cycle(-1));
document.querySelector("#next")?.addEventListener("click", () => cycle(1));
document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const button = target.closest<HTMLButtonElement>("[data-action]");
    const action = button?.dataset.action;
    if (!button) return;
    if (action === "approve" || action === "resolve") {
        const finding = button.closest<HTMLElement>("[data-finding]");
        if (!finding) return;
        if (action === "approve") {
            finding.dataset.approved = "true";
            button.disabled = true;
            button.textContent = "Approved for implementation";
            const approval = finding.querySelector<HTMLElement>("[data-approval]");
            if (approval) {
                approval.textContent = "Approved for implementation";
                approval.classList.remove("pending");
                approval.classList.add("approved");
            }
        } else {
            const resolved = finding.dataset.resolved !== "true";
            finding.dataset.resolved = String(resolved);
            button.textContent = resolved ? "Reactivate thread" : "Mark thread resolved";
            const status = finding.querySelector<HTMLElement>("[data-thread-status]");
            if (status) {
                status.textContent = resolved ? "Thread resolved" : "Thread active";
                status.classList.toggle("resolved", resolved);
                status.classList.toggle("pending", !resolved);
            }
        }
        updateSummary();
    } else if (action === "show-findings") {
        document.querySelector<HTMLElement>(".diff-file")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
});
document.addEventListener("keydown", (event) => {
    if (isEditable(event.target)) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); cycle(-1); }
    if (event.key === "ArrowRight") { event.preventDefault(); cycle(1); }
});
show(selectedVariant());

export {};
