const reviewers = ["A", "B", "C"];
const reviewerNames = { A: "mai-code-2", B: "gpt-6.2-sol", C: "gpt-6.2-astra" };
const reviewerNodes = ["reviewer-a", "reviewer-b", "reviewer-c"];
const examples = [
    {
        id: "abort", title: "A retry ignores cancellation", claim: "Illustrative claim: a cancelled request can be retried. Check cancellation before retrying.",
        proposers: ["A", "B"], votes: ["agree", "agree", "agree"], severity: "required", triage: "fix",
        reasons: ["The changed retry path misses cancellation.", "Same issue and same remedy as A’s proposal.", "I did not propose it, but the shared evidence supports it."],
        reason: "Clear in-scope remedy on the reviewed revision.",
    },
    {
        id: "note", title: "An old timeout note", claim: "Illustrative FYI: a timeout comment was already outdated in the base. It is not a new defect.",
        proposers: ["B"], votes: ["agree", "agree", "agree"], severity: "fyi", triage: "skip",
        reasons: ["The base already has the same outdated comment.", "Keep it informational; it is not caused by this change.", "Agree with the pre-existing assessment and FYI severity."],
        reason: "Pre-existing, informational context; no in-scope fix.",
    },
    {
        id: "expiry", title: "Cache expiry needs a decision", claim: "Illustrative suggestion: the changed cache behavior raises a product choice about when entries should expire.",
        proposers: ["C"], votes: ["agree", "agree", "agree"], severity: "optional", triage: "ask",
        reasons: ["The trade-off is real; a policy choice is still needed.", "An improvement is possible, but the desired behavior is not specified.", "I proposed it; the remedy needs the user’s preference."],
        reason: "Should entries expire after a fixed duration or on explicit refresh?",
    },
    {
        id: "guard", title: "A suspected missing null guard", claim: "Illustrative hypothesis: a caller might pass null. Another reviewer finds an upstream guard.",
        proposers: ["A"], votes: ["agree", "disagree", "uncertain"], severity: "required", triage: null,
        reasons: ["I still suspect an unguarded caller.", "The reachable caller already rejects null.", "The proposed failing path is not demonstrated."],
        reason: "Not every reviewer supports the claim. Retain the reasons; do not publish a finding.",
    },
];
const happy = [
    {
        label: "Pin", title: "Start with the same question.", status: "Request pinned", active: ["request"],
        description: "The provider saves the diff, scope, base and head, focus, goal, and standards. The owning conversation receives one kickoff. Every reviewer gets the same pinned change.",
        noteTitle: "One shared reference point", note: "The live checkout may move. Review evidence stays tied to the captured revision, not silently to newer edits.",
    },
    {
        label: "Coordinate", title: "One root owns the choreography.", status: "Coordinating", active: ["root"],
        description: "The owning conversation creates exactly one root sub-session. The root joins the run, tracks each launch before it starts, and records the session that actually launched.",
        noteTitle: "Coordination is not another review", note: "The root launches reviewers, records their reports and submits the final result. It does not impersonate a reviewer.",
    },
    {
        label: "Parallel", title: "Three independent lines of inquiry.", status: "Reviewing", active: reviewerNodes,
        description: "The root launches the selected reviewer sub-sessions in parallel. Each examines the pinned change and base, checks applicable standards and requirements, and tests hypotheses against the available evidence.",
        noteTitle: "Read-only by design", note: "Reviewers do not edit, format, build, create sessions, or apply fixes. A zero-candidate report is a valid result.",
    },
    {
        label: "Propose", title: "Reports are ready. Findings are not.", status: "Reports ready", active: reviewerNodes,
        description: "The root validates and saves each reviewer’s initial report. Our invented example contains five proposals. These are candidates, not five published findings and not final votes.",
        noteTitle: "5 proposals ≠ 5 findings", note: "A and B independently proposed the same retry issue. C did not propose it at all. That does not predict C’s later vote.",
    },
    {
        label: "Discuss", title: "Join the evidence. Reuse the reviewers.", status: "Discussing", active: ["consensus", ...reviewerNodes],
        description: "After every report succeeds, the root creates the consensus child. It groups only matching issues and remedies, asks all the same reviewers to discuss every group, then shares their responses for independent final votes.",
        noteTitle: "5 proposals → 4 groups", note: "The two retry proposals become one group. Original contributions and evidence remain distinct. The consensus child has no vote of its own.",
    },
    {
        label: "Publish", title: "Unanimous support is the publication gate.", status: "Finalized", active: ["consensus", "published", "withheld"],
        description: "Each selected reviewer votes on every group: agree, disagree, or uncertain. The root submits the result; the provider publishes only groups with every vote present and agreeing. Here, three of four groups make it.",
        noteTitle: "Support is broader than authorship", note: "C supports the retry finding without having proposed it. The null-guard claim is retained as not published, with the disagreement and uncertainty visible.",
    },
    {
        label: "Decide", title: "Agreement is not permission to edit.", status: "Policy decides", active: ["triage"],
        description: "Unless read-only, the consensus child also supplies fix / skip / ask decisions before finalization. Now the provider applies your after-review policy; publication alone never authorizes a fix.",
        noteTitle: "Try the policy selector below", note: "Automatically apply all eligible fixes, only Required and Critical fixes, or none. With None, reviewers still decide what to fix. Read-only skips triage as well.",
    },
    {
        label: "Rate", title: "You have the last word on usefulness.", status: "Your assessment", active: ["usefulness"],
        description: "Try Useful or Not useful on a published sample below. Your rating overrides the child’s usefulness assessment for that finding, without changing the reviewer votes, publication, or permission to fix.",
        noteTitle: "A separate feedback loop", note: "After triage, fix counts as useful, skip as not useful, and ask stays unrated. Your explicit vote takes precedence. It does not rewrite the reviewers’ history.",
    },
];
function initialSteps() {
    return happy.slice(0, 4);
}
const scenarios = {
    happy,
    stop: [
        ...initialSteps(),
        {
            label: "Stop", title: "Stop begins a handshake.", status: "Stopping", active: ["root", ...reviewerNodes],
            description: "In this example, you request Stop after initial reports and before consensus. The request reaches the root, which archives this run’s children and settles launches. Already saved reports remain visible.",
            noteTitle: "Not stopped yet", note: "Sending Stop is not proof that work ended. The run stays Stopping while any launch or required shutdown is unverified.",
        },
        {
            label: "Verify", title: "An unverified shutdown keeps the gate closed.", status: "Stopping", active: ["root", "reviewer-c"],
            description: "Illustrative blocker: one reviewer’s shutdown evidence is unavailable. The provider refuses to confirm the stop. The root must reconcile or retry; the UI must not claim success.",
            noteTitle: "Missing logs are not a shutdown", note: "If the root cannot confirm, the owning conversation handles the fallback. A missing local log can leave the real run Stopping until the problem is resolved.",
        },
        {
            label: "Stopped", title: "Only verified cleanup completes the stop.", status: "Stopped", active: ["root"],
            description: "For this simulated outcome, all launches are now settled and the required session shutdowns are verified. The provider accepts the confirmation. No consensus findings or fixes were produced.",
            noteTitle: "This step assumes verified evidence", note: "Next in this guide advances an invented example. In the real product, time passing or clicking again cannot substitute for shutdown verification. Unrelated work is not stopped.",
        },
    ],
    error: [
        ...happy.slice(0, 3),
        {
            label: "Failure", title: "One missing report breaks the join.", status: "Reviewer failed", active: ["reviewer-c"],
            description: "Illustrative failure: reviewer C ends without a usable report. A and B’s successful reports stay saved, but the root records C’s actual error instead of substituting another model.",
            noteTitle: "Coverage is incomplete", note: "A failed report is not a report with zero findings. Saved candidates do not bypass the requirement for every selected reviewer.",
        },
        {
            label: "Partial", title: "Report the limitation. Do not invent agreement.", status: "Partial run", active: ["root"],
            description: "With some successful reports and one failure, this run ends partial. Consensus is not started and no candidates are published. A missing discussion response or final vote would also prevent successful finalization.",
            noteTitle: "No findings published ≠ a clean review", note: "The root summarizes the error. Sessions are kept or archived according to the setting. Existing reports remain available for inspection.",
        },
    ],
};
const details = {
    request: {
        title: "The pinned request", role: "The provider captures the review scope and revision before reviewers start.",
        input: "Diff, base and head, paths, focus, goal or spec, and repository standards.",
        output: "A reviewer brief and pinned diff, followed by one kickoff to the owning conversation.",
        boundary: "A later working-tree edit does not silently replace the pinned diff.",
    },
    root: {
        title: "The root coordinator", role: "One review sub-session, created by the owning conversation, owns dispatch and finalization.",
        input: "The run’s one-time join grant, pinned request, and exact selected reviewer models.",
        output: "Tracked launches, saved reports, one consensus child, and a final result with summary and questions.",
        boundary: "The root submits actual reviewer results. It never invents a reviewer’s report or vote.",
    },
    "reviewer-a": reviewerDetail("A", "Two illustrative proposals: the retry issue and suspected missing null guard."),
    "reviewer-b": reviewerDetail("B", "Two illustrative proposals: the same retry issue and an old timeout note."),
    "reviewer-c": reviewerDetail("C", "One illustrative proposal: the cache-expiry policy question."),
    consensus: {
        title: "The consensus child", role: "A separate child coordinates discussion and votes after every initial report succeeds.",
        input: "Original candidates, evidence, pinned diff, and the existing reviewer sessions.",
        output: "Conservative groups, every reviewer’s discussion and final vote, plus fix / skip / ask triage unless read-only.",
        boundary: "It does not independently review the change or vote for reviewers. It asks the same reviewers, not new replacements.",
    },
    published: {
        title: "Published in your review", role: "The root finalizes; the provider checks unanimous support and creates review threads.",
        input: "One agree vote per selected model for each group, with discussion and rationale.",
        output: "One finding per agreed group with original contributions, evidence, anchors, and final votes retained.",
        boundary: "Published is not posted to GitHub, not proof of correctness, and not approval to fix.",
    },
    withheld: {
        title: "Not published, not hidden", role: "A group with disagreement or uncertainty does not become a published finding.",
        input: "The same grouped proposals and each reviewer’s independent final judgement.",
        output: "The candidates and their vote reasons remain in the run for inspection.",
        boundary: "An absent reviewer or vote is an error, not an uncertain vote that the coordinator can manufacture.",
    },
    triage: {
        title: "Action is a separate decision", role: "For sub-session runs, the consensus child triages agreed findings before the root finalizes.",
        input: "The discussion, an agreed finding, the reviewed revision, and the user’s after-review policy.",
        output: "Fix for a clear remedy, skip with a reason, or ask with a concrete question. Eligible fixes follow the normal delivery queue.",
        boundary: "Read-only skips triage. Ask-before-fixing requires approval. Stale, FYI, and unconfirmed findings are never automatically approved.",
    },
    usefulness: {
        title: "Your usefulness assessment", role: "The user rates a published finding independently of reviewer agreement and action.",
        input: "Your Useful or Not useful choice on one finding.",
        output: "Your rating overrides the child’s assessment for that finding. Fix otherwise counts useful; skip not useful; ask is unrated.",
        boundary: "A usefulness vote does not fix code, approve delivery, resolve the thread, or change consensus votes.",
    },
};
function reviewerDetail(reviewer, output) {
    return {
        title: `Reviewer ${reviewer} · ${reviewerNames[reviewer]}`,
        role: "An independently selected model reviews read-only, then returns to the same conversation for discussion and voting.",
        input: "The shared pinned brief, full diff, relevant base behavior, applicable requirements, standards, and tests.",
        output: `${output} Later: its own discussion and a final vote on every group.`,
        boundary: "Initial authorship and later support are different. The labels here are configured examples, not a mandatory model list.",
    };
}
function element(id, constructor) {
    const result = document.getElementById(id);
    if (!(result instanceof constructor))
        throw new Error(`Missing required element: ${id}`);
    return result;
}
const flow = element("flow", HTMLDivElement);
const play = element("play", HTMLButtonElement);
const back = element("back", HTMLButtonElement);
const next = element("next", HTMLButtonElement);
const restart = element("restart", HTMLButtonElement);
const scenarioSelect = element("scenario", HTMLSelectElement);
const policySelect = element("policy", HTMLSelectElement);
const stepsList = element("steps", HTMLOListElement);
const findings = element("findings", HTMLDivElement);
const announcement = element("announcement", HTMLParagraphElement);
const nodes = new Map();
for (const button of flow.querySelectorAll("[data-node]")) {
    const id = button.dataset.node;
    if (id && id in details)
        nodes.set(id, button);
}
let scenario = "happy";
let policy = "ask";
let stepIndex = 0;
let selected = "request";
let playing = false;
let timer;
const ratings = new Map();
const escape = (value) => value.replace(/[&<>"']/g, character => {
    const escaped = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return escaped[character] ?? character;
});
function currentStep() {
    const step = scenarios[scenario][stepIndex];
    if (!step)
        throw new Error("Invalid simulation step");
    return step;
}
function text(id, value) {
    const target = document.getElementById(id);
    if (!target)
        throw new Error(`Missing text target: ${id}`);
    target.textContent = value;
}
function paused() {
    playing = false;
    if (timer !== undefined)
        window.clearTimeout(timer);
    timer = undefined;
    document.body.classList.remove("playing");
    play.textContent = "Play walkthrough";
    play.setAttribute("aria-pressed", "false");
}
function schedule() {
    if (!playing)
        return;
    timer = window.setTimeout(() => {
        if (stepIndex < scenarios[scenario].length - 1) {
            stepIndex++;
            selected = currentStep().active[0] ?? "request";
            render();
        }
        if (stepIndex === scenarios[scenario].length - 1)
            paused();
        else
            schedule();
    }, 5200);
}
function navigate(index) {
    paused();
    stepIndex = Math.max(0, Math.min(index, scenarios[scenario].length - 1));
    selected = currentStep().active[0] ?? "request";
    render();
}
function buildSteps() {
    stepsList.replaceChildren(...scenarios[scenario].map((step, index) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = step.label;
        button.setAttribute("aria-label", `Step ${index + 1}: ${step.label}`);
        button.addEventListener("click", () => navigate(index));
        item.append(button);
        return item;
    }));
}
function renderInspector() {
    const detail = details[selected];
    text("inspector-title", detail.title);
    text("inspector-role", detail.role);
    text("inspector-input", detail.input);
    text("inspector-output", detail.output);
    text("inspector-boundary", detail.boundary);
    for (const [id, node] of nodes) {
        node.classList.toggle("selected", id === selected);
        node.setAttribute("aria-pressed", String(id === selected));
        node.setAttribute("aria-controls", "inspector-title");
    }
}
const edges = [
    { from: "request", to: "root", step: 1 },
    ...reviewerNodes.map(to => ({ from: "root", to, step: 2 })),
    ...reviewerNodes.map(from => ({ from, to: "consensus", step: 4, discussion: true })),
    { from: "consensus", to: "published", step: 5 },
    { from: "consensus", to: "withheld", step: 5 },
    { from: "published", to: "triage", step: 6 },
    { from: "published", to: "usefulness", step: 7 },
];
function drawConnections() {
    const svg = document.getElementById("connections");
    if (!(svg instanceof SVGSVGElement))
        return;
    const bounds = flow.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${bounds.width} ${bounds.height}`);
    svg.innerHTML = '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M1 1 L7 4 L1 7" fill="none" stroke="context-stroke" stroke-width="1.4"/></marker></defs>';
    for (const edge of edges) {
        const from = nodes.get(edge.from)?.getBoundingClientRect();
        const to = nodes.get(edge.to)?.getBoundingClientRect();
        if (!from || !to)
            continue;
        const horizontal = edge.from === "request";
        const x1 = (horizontal ? from.right : from.left + from.width / 2) - bounds.left;
        const y1 = (horizontal ? from.top + from.height / 2 : from.bottom) - bounds.top;
        const x2 = (horizontal ? to.left : to.left + to.width / 2) - bounds.left;
        const y2 = (horizontal ? to.top + to.height / 2 : to.top) - bounds.top;
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        const mid = y1 + (y2 - y1) / 2;
        path.setAttribute("d", horizontal ? `M${x1},${y1} L${x2 - 2},${y2}` : `M${x1},${y1} V${mid} H${x2} V${y2 - 3}`);
        const effectiveStep = scenario === "happy" ? stepIndex : Math.min(stepIndex, 3);
        const active = edge.step === effectiveStep || (edge.step === 2 && effectiveStep === 3);
        path.setAttribute("class", `connection${effectiveStep >= edge.step ? " reached" : ""}${active ? " active" : ""}${active && edge.discussion ? " discussion" : ""}`);
        path.setAttribute("marker-end", "url(#arrow)");
        if (active && edge.discussion)
            path.setAttribute("marker-start", "url(#arrow)");
        svg.append(path);
    }
}
function initialRating(example) {
    if (policy === "read-only" || stepIndex < 6)
        return undefined;
    if (example.triage === "fix")
        return "useful";
    if (example.triage === "skip")
        return "not-useful";
    return undefined;
}
function renderTriage(example) {
    if (scenario !== "happy" || stepIndex < 6 || example.triage === null)
        return "";
    if (policy === "read-only")
        return '<div class="decision"><strong>Read-only</strong>No child triage or fix delivery. You can still rate usefulness.</div>';
    let route = "";
    if (example.triage === "fix")
        route = policy === "ask" || (policy === "required" && !["required", "critical"].includes(example.severity))
            ? "Held for your approval; nothing is delivered yet."
            : "Eligible fix would enter the coding session’s delivery queue. This simulation changes no code.";
    if (example.triage === "skip")
        route = "No fix is delivered; an FYI is not approvable.";
    if (example.triage === "ask")
        route = "The owning conversation brings this question to you; no fix is delivered.";
    return `<div class="decision"><strong>${example.triage === "ask" ? "Ask you" : example.triage === "fix" ? "Fix" : "Skip"}</strong>${escape(example.reason)}<br>${route}</div>`;
}
function renderRating(example) {
    if (scenario !== "happy" || stepIndex < 7 || example.triage === null)
        return "";
    const user = ratings.get(example.id);
    const effective = user ?? initialRating(example);
    const result = effective === "useful" ? "Useful" : effective === "not-useful" ? "Not useful" : "Unrated";
    return `<div class="rating"><p>Your usefulness vote · separate from action</p>
    <div class="rating-controls" role="group" aria-label="Rate usefulness: ${escape(example.title)}">
      <button type="button" data-finding="${example.id}" data-rating="useful" aria-pressed="${user === "useful"}">Useful</button>
      <button type="button" data-finding="${example.id}" data-rating="not-useful" aria-pressed="${user === "not-useful"}">Not useful</button>
      <button type="button" data-finding="${example.id}" data-rating="clear"${user === undefined ? " disabled" : ""}>Clear my vote</button>
    </div><p class="rating-result">${result} · ${user ? "your vote" : effective ? "child assessment" : "no assessment"}</p></div>`;
}
function renderEvidence() {
    const summary = element("evidence-summary", HTMLDivElement);
    policySelect.disabled = scenario !== "happy" || stepIndex < 6;
    if (stepIndex < 3) {
        summary.textContent = "Initial proposals, final votes, and decisions will appear here as the review progresses.";
        findings.innerHTML = '<p class="pending-evidence">Nothing has been reported yet. Use Next or choose Propose above to see the invented sample reports.</p>';
        return;
    }
    const finalVotes = scenario === "happy" && stepIndex >= 5;
    const grouped = scenario === "happy" && stepIndex >= 4;
    const visible = scenario === "error" ? examples.filter(example => !example.proposers.includes("C")) : examples;
    const proposals = visible.reduce((total, example) => total + example.proposers.length, 0);
    summary.innerHTML = `<span class="metric"><strong>${proposals}</strong> initial proposals</span>
    <span aria-hidden="true">→</span><span class="metric"><strong>${grouped ? "4" : "—"}</strong> consensus groups</span>
    <span aria-hidden="true">→</span><span class="metric"><strong>${finalVotes ? "3" : "0"}</strong> published findings</span>
    ${finalVotes ? '<span class="metric"><strong>1</strong> group not published</span>' : ""}`;
    findings.innerHTML = visible.map(example => {
        const agrees = example.votes.every(vote => vote === "agree");
        const state = finalVotes ? agrees ? "Published · 3/3 agree" : "Not published · 1/3 agree" : grouped ? "Grouped · awaiting votes" : "Initial proposal only";
        const proposers = example.proposers.map(reviewer => `${reviewer} · ${reviewerNames[reviewer]}`).join(" + ");
        const voteRows = reviewers.map((reviewer, index) => {
            const decision = example.votes[index];
            const available = scenario !== "error" || reviewer !== "C";
            return `<li><span class="vote-label">${reviewer} · ${reviewerNames[reviewer]}</span><span class="${finalVotes ? `vote-decision ${decision}` : "vote-label"}">${finalVotes ? `${decision === "agree" ? "✓" : decision === "disagree" ? "×" : "?"} ${decision}` : available ? "No final vote yet" : "Reviewer failed"}</span></li>`;
        }).join("");
        const reasons = finalVotes ? `<details><summary>Read the final vote reasons</summary>${reviewers.map((reviewer, index) => `<p><strong>${reviewer}:</strong> ${escape(example.reasons[index] ?? "")}</p>`).join("")}</details>` : "";
        return `<article class="finding" data-example="${example.id}">
      <div class="finding-header"><h3>${example.title}</h3><span class="finding-state ${finalVotes ? agrees ? "accepted" : "dropped" : ""}">${state}</span></div>
      <p class="finding-copy">${example.claim}</p>
      <p class="proposal-line"><strong>Originally proposed by</strong> ${proposers}${example.proposers.length > 1 ? `<br>${grouped ? "Two equivalent proposals, one group. Both contributions are retained." : "Two independent proposals; not deduplicated yet."}` : ""}</p>
      <ul class="vote-list" aria-label="Later consensus votes">${voteRows}</ul>${reasons}
      ${finalVotes ? `<p class="finding-copy">${agrees ? `Published severity: ${example.severity}.` : example.reason}</p>` : ""}
      ${renderTriage(example)}${renderRating(example)}
    </article>`;
    }).join("");
}
function render() {
    const step = currentStep();
    text("step-count", `Step ${stepIndex + 1} / ${scenarios[scenario].length}`);
    text("step-title", step.title);
    text("step-description", step.description);
    text("run-status", step.status);
    text("join-caption", scenario === "happy" && stepIndex === 4 ? "DISCUSS ↔ VOTE · same reviewers, not replacements" : "JOIN · reports return through the root");
    element("run-status", HTMLSpanElement).classList.toggle("warning", scenario !== "happy" && stepIndex >= 3);
    const stageNote = element("stage-note", HTMLDivElement);
    stageNote.classList.toggle("warning", scenario !== "happy" && stepIndex >= 3);
    stageNote.innerHTML = `<strong>${escape(step.noteTitle)}</strong>${escape(step.note)}`;
    announcement.textContent = `Step ${stepIndex + 1}: ${step.title} ${step.status}.`;
    back.disabled = stepIndex === 0;
    next.disabled = stepIndex === scenarios[scenario].length - 1;
    stepsList.querySelectorAll("button").forEach((button, index) => {
        if (index === stepIndex)
            button.setAttribute("aria-current", "step");
        else
            button.removeAttribute("aria-current");
        button.classList.toggle("past", index < stepIndex);
    });
    const reached = new Set(scenarios[scenario].slice(0, stepIndex + 1).flatMap(previous => previous.active));
    for (const [id, node] of nodes) {
        node.disabled = false;
        node.classList.toggle("reached", reached.has(id));
        node.classList.toggle("active", step.active.includes(id));
        node.classList.toggle("problem", scenario === "error" && id === "reviewer-c" && stepIndex >= 3);
        const label = node.querySelector(".node-status");
        if (label) {
            const reviewer = reviewerNodes.includes(id);
            label.textContent = reviewer
                ? scenario === "error" && stepIndex >= 3 && id === "reviewer-c" ? "Failed · no report"
                    : scenario === "stop" && stepIndex === 6 ? "Shutdown verified"
                        : scenario === "stop" && stepIndex >= 4 ? "Stop being verified"
                            : stepIndex >= 5 && scenario === "happy" ? "Final votes recorded"
                                : stepIndex >= 4 && scenario === "happy" ? "Discussing + voting"
                                    : stepIndex >= 3 ? "Report ready"
                                        : stepIndex === 2 ? "Reviewing in parallel" : "Independent"
                : id === "published" ? (scenario === "happy" && stepIndex >= 5 ? "3 published findings" : "Unanimous only")
                    : id === "withheld" ? (scenario === "happy" && stepIndex >= 5 ? "1 group not published" : "Not unanimous")
                        : label.textContent;
        }
    }
    renderInspector();
    renderEvidence();
    drawConnections();
}
play.disabled = false;
restart.disabled = false;
scenarioSelect.disabled = false;
play.setAttribute("aria-pressed", "false");
play.addEventListener("click", () => {
    if (playing) {
        paused();
        return;
    }
    if (stepIndex === scenarios[scenario].length - 1)
        navigate(0);
    playing = true;
    document.body.classList.add("playing");
    play.textContent = "Pause walkthrough";
    play.setAttribute("aria-pressed", "true");
    schedule();
});
back.addEventListener("click", () => navigate(stepIndex - 1));
next.addEventListener("click", () => navigate(stepIndex + 1));
restart.addEventListener("click", () => { ratings.clear(); navigate(0); });
scenarioSelect.addEventListener("change", () => {
    const value = scenarioSelect.value;
    if (value !== "happy" && value !== "stop" && value !== "error")
        return;
    scenario = value;
    ratings.clear();
    buildSteps();
    navigate(0);
});
policySelect.addEventListener("change", () => {
    const value = policySelect.value;
    if (value !== "ask" && value !== "fix" && value !== "required" && value !== "read-only")
        return;
    paused();
    policy = value;
    renderEvidence();
    announcement.textContent = `Simulation policy: ${policySelect.selectedOptions[0]?.textContent ?? policy}. No real action is taken.`;
});
for (const [id, node] of nodes)
    node.addEventListener("click", () => {
        paused();
        selected = id;
        renderInspector();
        announcement.textContent = `Inspecting ${details[id].title}. ${details[id].boundary}`;
    });
findings.addEventListener("click", event => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement))
        return;
    const id = target.dataset.finding;
    const rating = target.dataset.rating;
    const example = examples.find(item => item.id === id);
    if (!example || scenario !== "happy" || stepIndex !== 7 || example.triage === null)
        return;
    if (rating === "clear")
        ratings.delete(example.id);
    else if (rating === "useful" || rating === "not-useful")
        ratings.set(example.id, rating);
    else
        return;
    renderEvidence();
    const focusRating = rating === "clear" ? "useful" : rating;
    findings.querySelector(`[data-finding="${example.id}"][data-rating="${focusRating}"]`)?.focus({ preventScroll: true });
    announcement.textContent = rating === "clear" ? `Your vote on ${example.title} was cleared.` : `You rated ${example.title} ${rating.replace("-", " ")}. Reviewer votes and fix permissions are unchanged.`;
});
document.addEventListener("visibilitychange", () => { if (document.hidden)
    paused(); });
new ResizeObserver(drawConnections).observe(flow);
buildSteps();
render();
export {};
