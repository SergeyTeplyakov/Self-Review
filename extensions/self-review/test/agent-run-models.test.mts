import { test } from "node:test";
import assert from "node:assert/strict";
import { agentRunModelsHtml, setAgentRunModel } from "./modules.mjs";
import type { AgentRunModelsData } from "../src/web/agent-run-models.mjs";
import type { AgentRunState } from "../src/web/agent-run-view.mjs";

const data: AgentRunModelsData = {
    active: false,
    complete: true,
    decided: true,
    models: [{
        model: "model<&",
        index: 0,
        proposals: 3,
        published: 2,
        voteOnly: [{ id: "voted-on", title: "<other reviewer's finding>" }],
        useful: 1,
        notUseful: 0,
        unrated: 1,
        rejected: 1,
        opportunities: 1,
        ms: 1200,
        reviewMs: 1000,
        laterMs: 200,
        reportMs: 2000,
        credits: 2_000_000_000,
        partial: false,
    }],
    coordination: [
        { role: "consensus", ms: 500, credits: null, partial: false, present: true },
        { role: "root", ms: 300, credits: null, partial: false, present: true },
    ],
    groupTotal: 2,
    proposalTotal: 3,
    findings: [{ id: "one" }, { id: "two" }],
    selectedRun: { run: { runId: "run" }, cost: { label: "Total AI credits", amount: 4_000_000_000, partial: false, detail: "Review sub-sessions" }, durationMs: 5000 },
    rated: 1,
    useful: 1,
    opportunityCount: 1,
};

const helpers = {
    escape: (value: unknown) => String(value).replace(/[&<>"']/g, (character) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]!),
    formatDuration: (ms: number) => `${ms}ms`,
    formatCredits: (nanoAiu: number) => String(nanoAiu / 1_000_000_000),
    modelActivity: () => null,
    sessionRoleActivity: () => null,
};

test("Agent reviews model comparison renders its columns, totals, actions and escaped model names", () => {
    const html = agentRunModelsHtml(data, "model<&", helpers);

    assert.match(html, /<th>Model<\/th><th[^>]*>Useful<\/th><th[^>]*>Simplifications<\/th><th[^>]*>Time<\/th><th[^>]*>AI credits<\/th>/);
    assert.match(html, /3 proposals → 2 distinct → 2 kept/);
    assert.match(html, /aria-label="Filter findings by model&lt;&amp;"[^>]*><span class="ar-chip"[^>]*>model&lt;&amp;<\/span>/);
    assert.match(html, /data-value="" aria-pressed="true"/);
    assert.match(html, /3 proposed · 2 published/);
    assert.match(html, /<summary>1 vote-only<\/summary>.*data-action="agent-run-show" data-value="voted-on">&lt;other reviewer&#39;s finding&gt;/);
    assert.match(html, /<tr class="ar-total">/);
    assert.equal((html.match(/<td colspan="2"/g) ?? []).length, 2);
});

test("model filter action resets the finding view and accepts a clear selection", () => {
    const state: AgentRunState = { runId: "run", filter: "reported", model: "old-model", selected: "finding" };

    setAgentRunModel(state, "new-model");
    assert.deepEqual(state, { runId: "run", filter: "all", model: "new-model", selected: "" });

    setAgentRunModel(state, "");
    assert.deepEqual(state, { runId: "run", filter: "all", model: "", selected: "" });
});
