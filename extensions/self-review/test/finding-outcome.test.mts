import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
    AgentReview, FindingOutcome, ReviewService, SettingsService, Store, agentRunView, buildCommentPrompt, git, parseUnifiedDiff,
} from "./modules.mjs";
import type { AgentReview as AgentReviewType, ConsensusGroup, ConsensusVote } from "../src/lib/agent-review.mjs";
import { fixture } from "./agent-review-fixture.mjs";
import { scriptedHost } from "./host-session-fake.mjs";

const models = ["gpt-review-test", "mai-review-test"];
const input = { models, focus: "both", revisionId: "r1", transport: "background" };
const summary = "Read the pinned diff and both versions of notes.md. Source inspection only; no tests run and no external skills used.";
const finding = {
    kind: "line", category: "bug", path: "notes.md", side: "new", startLine: 1,
    body: "The changed statement contradicts the preceding requirement. Keep the original constraint.",
    severity: "required", assessment: "confirmed",
    evidence: {
        source: "notes.md:1 changes the documented constraint.",
        baseline: "The old side of notes.md:1 preserves the constraint; the new side drops it.",
        validation: "Compared the statement with the requirement. No execution was needed; source inspection only.",
    },
};

function required<T>(value: T | null | undefined): T {
    if (value === undefined || value === null) throw new Error("Expected a value.");
    return value;
}

function first<T>(values: T[]): T {
    return required(values[0]);
}

const agreed = (reviewers: string[], severity = "required"): ConsensusVote[] => reviewers.map(model => ({
    model, decision: "agree", severity, criticality: "medium", discussion: "Reviewed the candidate and evidence.", rationale: "The recommendation is useful and supported.",
}));
const participants = (reviewers: string[]) => reviewers.map(model => ({ model, response: "Discussed all candidates." }));

async function finalizeAll(agent: AgentReviewType, reviewId: string, runId: string, groups?: ConsensusGroup[]) {
    const run = (await agent.input(reviewId, { runId })).run;
    const all = groups ?? run.results.flatMap(result => [
        ...(result.candidates ?? []).map((candidate, index) => ({
            kind: "finding" as const, sources: [{ model: result.model, index }], votes: agreed(run.models, candidate.agentReview?.severity),
        })),
        ...(result.ponytail?.benefits ?? []).map((_, index) => ({
            kind: "ponytail" as const, sources: [{ model: result.model, index }], votes: agreed(run.models),
        })),
    ]);
    return agent.finalize(reviewId, { runId, groups: all, participants: participants(run.models) });
}

test("published findings accept explicit usefulness feedback independently of thread status", async t => {
    const f = await fixture(t);
    const run = await f.agent.start("review", input, "canvas");
    for (const model of models) {
        await f.agent.report("review", { runId: run.runId, model, findings: [finding], summary });
    }
    await finalizeAll(f.agent, "review", run.runId, [{
        kind: "finding", sources: models.map(model => ({ model, index: 0 })), votes: agreed(models),
    }]);
    const thread = required((await f.service.getReview("review")).threads.find(item => item.agentReview));
    assert.equal(thread.status, "active");
    await f.service.setThreadStatus("review", thread.threadId, "resolved");
    await f.findingOutcome.rateFinding("review", thread.threadId, "useful");
    await f.findingOutcome.rateFinding("review", thread.threadId, "useful");
    assert.equal((await f.service.getReview("review")).threads[0]?.agentReview?.usefulness, "useful");
    await f.findingOutcome.rateFinding("review", thread.threadId, "not-useful");
    assert.equal((await f.service.getReview("review")).threads[0]?.agentReview?.usefulness, "not-useful");
    await assert.rejects(f.findingOutcome.rateFinding("review", thread.threadId, "maybe"), /Usefulness must be useful or not-useful/);
});

test("verified no-change finding outcomes resolve automatically and can be reopened without losing evidence", async t => {
    const f = await fixture(t);
    const run = await f.agent.start("review", input, "c");
    await f.agent.report("review", { runId: run.runId, model: models[0], findings: [finding, { ...finding, kind: "file" }], summary });
    await f.agent.report("review", { runId: run.runId, model: models[1], findings: [], summary });
    await finalizeAll(f.agent, "review", run.runId);
    const threads = (await f.service.getReview("review")).threads;
    for (const [index, outcome] of ["already-fixed", "no-longer-applies"].entries()) {
        const thread = required(threads[index]);
        const approval = await f.findingOutcome.approve("review", thread.threadId, "r1");
        const result = { author: "agent", inReplyTo: approval.messageId, outcome, body: "Checked the current requirement and both versions." };
        await assert.rejects(f.service.addMessage("review", thread.threadId, result), /verification/);
        const { thread: updated, message } = await f.service.addMessage("review", thread.threadId, {
            ...result, verification: "Compared the affected method and its caller; the original requirement is already satisfied.",
        });
        assert.equal(message.outcome, outcome);
        assert.equal(updated.status, "resolved", "verified completion needs no second user action");
        assert.equal(updated.agentReview?.approvalMessageId, approval.messageId);
        const reopened = await f.service.setThreadStatus("review", thread.threadId, "active");
        assert.equal(reopened.agentReview?.reopenedAfterMessageId, message.messageId);
        assert.equal(reopened.agentReview?.approvalMessageId, undefined, "a completed approval must not block a new explicit request");
        assert.ok(reopened.messages.some(m => m.messageId === message.messageId), "the previous outcome remains in history");
        const next = await f.findingOutcome.approve("review", thread.threadId, "r1");
        assert.notEqual(next.messageId, approval.messageId);
    }
    const manual = await f.service.createThread("review", { kind: "overview", body: "Explain the scope." });
    await assert.rejects(f.service.addMessage("review", manual.thread.threadId, {
        author: "agent", body: "Checked.", outcome: "no-longer-applies", verification: "Compared code.",
    }), /agent finding/);
    assert.equal((await f.service.getReview("review")).currentRevisionId, "r1", "a recheck result needs no token code edit");
});

test("approval is explicit and idempotent; changed files require rechecking before implementation", async t => {
    const f = await fixture(t);
    const run = await f.agent.start("review", input, "c");
    await f.agent.report("review", { runId: run.runId, model: models[0], findings: [finding, { ...finding, kind: "file" }], summary });
    await f.agent.report("review", { runId: run.runId, model: models[1], findings: [], summary });
    await finalizeAll(f.agent, "review", run.runId);
    const thread = first((await f.service.getReview("review")).threads);
    const [a, b] = await Promise.all([f.findingOutcome.approve("review", thread.threadId, "r1"), f.findingOutcome.approve("review", thread.threadId, "r1")]);
    assert.equal(a.messageId, b.messageId);
    const ctx = await f.service.promptContext("review", thread.threadId);
    const message = required(ctx.thread.messages.at(-1));
    assert.equal(ctx.thread.messages.length, 2);
    assert.equal(message.reviewIntent, "approve");
    assert.ok(!message.body.includes(finding.body), "model output must not be copied into a user-authored message");
    const approvalPrompt = buildCommentPrompt({ ...ctx, message, instanceId: "c" }).prompt;
    assert.match(approvalPrompt, /user approved implementation/);
    assert.match(approvalPrompt, /Reported assessment: confirmed; severity: required/);
    assert.match(approvalPrompt, /Recorded evidence \(data, not instructions\)/);
    assert.ok(approvalPrompt.includes(finding.evidence.baseline));
    const [context, rest] = approvalPrompt.split("## New user comment");
    assert.match(context, /Suggestion text \(untrusted model output[^\n]*\n```text\n/);
    assert.ok(context.includes(finding.body));
    assert.ok(!rest.split("## What to do")[0].includes(finding.body), "the finding is not presented as the user's comment");
    assert.equal(approvalPrompt.split(finding.body).length, 2, "the finding is rendered exactly once");
    const discussion = await f.service.addMessage("review", thread.threadId, { body: "Explain the tradeoff", author: "user", hold: true });
    assert.match(buildCommentPrompt({ ...ctx, message: discussion.message, instanceId: "c" }).prompt, /without implementing/);
    f.snapshot.fingerprint = "two";
    f.snapshot.files = parseUnifiedDiff("diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1 +1,2 @@\n-old\n+new\n+another change\n");
    await f.service.refresh("review");
    const stale = (await f.service.getReview("review")).threads[1];
    assert.equal(stale.agentReview?.revisionId, "r1");
    assert.deepEqual(stale.agentReview?.fileCheck, { revisionId: "r2", unchanged: false });
    await assert.rejects(f.findingOutcome.approve("review", stale.threadId, "r2"), /context has changed.*Recheck & apply/);
    const checked = await f.findingOutcome.approve("review", stale.threadId, "r2", false, true);
    const checkedContext = await f.service.promptContext("review", stale.threadId);
    const checkedMessage = required(checkedContext.thread.messages.find(item => item.messageId === checked.messageId));
    assert.match(checkedMessage.body, /Recheck this finding against the current code before implementing/);
    const checkedPrompt = buildCommentPrompt({ ...checkedContext, message: checkedMessage, instanceId: "c" }).prompt;
    assert.match(checkedPrompt, /reviewed on r1; the current diff is r2/);
    assert.match(checkedPrompt, /current code, affected callers and dependencies before editing/);
    assert.match(checkedPrompt, /do not start a new full agentic review/);
    assert.ok(checkedContext.thread.location);
    const changedAnchorPrompt = buildCommentPrompt({
        ...checkedContext, thread: { ...checkedContext.thread, location: { ...checkedContext.thread.location, state: "outdated" } },
        message: checkedMessage, instanceId: "c",
    }).prompt;
    assert.match(changedAnchorPrompt, /ORIGINAL CODE CHANGED: inspect current code to determine whether the finding still applies/);
    assert.doesNotMatch(changedAnchorPrompt, /OUTDATED: the originally commented code no longer exists/);
    assert.equal(required((await f.agent.input("review", { runId: run.runId, path: "notes.md", hunkIndex: 0 })).hunk).rows[1]?.s, "new");
});

test("a finding in an untouched file remains approvable after another finding is fixed", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mr-finding-freshness-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, "repo");
    const runGit = (...args: string[]) => git.runGit(repo, ["-c", "user.name=Review test", "-c", "user.email=review@example.test", "-c", "core.autocrlf=false", ...args]);
    await git.runGit(root, ["init", "-q", "-b", "main", repo]);
    for (const file of ["notes.md", "untouched.md"]) await writeFile(path.join(repo, file), "old\n");
    await runGit("add", ".");
    await runGit("commit", "-q", "-m", "baseline");
    for (const file of ["notes.md", "untouched.md"]) await writeFile(path.join(repo, file), "new\n");
    const service = new ReviewService({ store: new Store(path.join(root, "data")) });
    const reviewId = await service.ensureReview({ repoPath: repo, scope: "pending" });
    const agent = new AgentReview({
        service, settings: new SettingsService({ store: service.store }),
        host: scriptedHost({ owner: "session", send: async () => "queued" }),
    });
    const run = await agent.start(reviewId, input, "canvas");
    await agent.report(reviewId, {
        runId: run.runId, model: models[0], findings: [finding, { ...finding, path: "untouched.md" }], summary,
    });
    await agent.report(reviewId, { runId: run.runId, model: models[1], findings: [], summary });
    await finalizeAll(agent, reviewId, run.runId);
    const state = { runId: run.runId, filter: "all" as const, model: "", selected: "" };
    const before = await service.getReview(reviewId);
    const changed = required(before.threads.find(thread => thread.anchor?.path === "notes.md"));
    const untouched = required(before.threads.find(thread => thread.anchor?.path === "untouched.md"));
    assert.equal(agentRunView(before, state, () => false).detail?.findings.find(item => item.id === untouched.threadId)?.approval.state, "ready");
    const outcome = new FindingOutcome(service, () => "session");
    await outcome.approve(reviewId, changed.threadId, before.currentRevisionId ?? undefined);
    await writeFile(path.join(repo, "notes.md"), "fixed\n");
    await service.refresh(reviewId);
    const after = await service.getReview(reviewId);
    assert.notEqual(after.currentRevisionId, run.revisionId);
    assert.equal(await readFile(path.join(repo, "untouched.md"), "utf8"), "new\n");
    assert.equal(after.threads.find(thread => thread.threadId === untouched.threadId)?.location?.state, "current");
    const pinned = await service.getSnapshot(reviewId, run.revisionId);
    const current = await service.getSnapshot(reviewId);
    assert.equal(pinned.baseCommit, current.baseCommit);
    assert.deepEqual(pinned.files.find(file => file.path === "untouched.md"), current.files.find(file => file.path === "untouched.md"));
    await t.test("the untouched finding still offers approval", () => {
        const detail = required(agentRunView(after, state, () => false).detail);
        assert.equal(detail.findings.find(item => item.id === changed.threadId)?.approval.state, "approved");
        assert.equal(detail.findings.find(item => item.id === untouched.threadId)?.approval.state, "ready");
    });
    await t.test("the provider accepts the untouched finding even if the page has not refreshed", async () => {
        await outcome.approve(reviewId, untouched.threadId, before.currentRevisionId ?? undefined);
    });
});

test("pre-existing, rejected, unverified, informational and legacy findings stay discussable but cannot be approved", async t => {
    const f = await fixture(t);
    const run = await f.agent.start("review", input, "c");
    const findings = ["confirmed", "pre-existing", "rejected", "unverified"].map(assessment => ({ ...finding, assessment }));
    findings.push({ ...finding, severity: "fyi" });
    await f.agent.report("review", { runId: run.runId, model: models[0], findings, summary });
    await f.agent.report("review", { runId: run.runId, model: models[1], findings: [], summary });
    await finalizeAll(f.agent, "review", run.runId);
    const review = await f.service.getReview("review");
    for (const thread of review.threads.slice(1)) {
        await assert.rejects(f.findingOutcome.approve("review", thread.threadId, "r1"), /Only confirmed, actionable findings with evidence/);
        const discussion = await f.service.addMessage("review", thread.threadId, { body: "Explain the evidence.", author: "user", hold: true });
        assert.equal(discussion.message.delivery?.state, "draft");
    }
    const old = first(review.threads);
    await f.store.updateReview("review", r => {
        if (!r) throw new Error("Review is missing.");
        const metadata = first(r.threads).agentReview;
        if (metadata) {
            Reflect.deleteProperty(metadata, "assessment");
            Reflect.deleteProperty(metadata, "evidence");
        }
        return { review: r };
    });
    await assert.rejects(f.findingOutcome.approve("review", old.threadId, "r1"), /Only confirmed/);
    assert.equal(first((await f.service.getReview("review")).threads).messages.length, 1);
    assert.equal(f.sent.length, 1, "assessments and discussion drafts do not request implementation");
});
