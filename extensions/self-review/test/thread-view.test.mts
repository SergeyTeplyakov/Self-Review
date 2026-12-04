import { test } from "node:test";
import assert from "node:assert/strict";
import type { Lesson, ReviewThread } from "../types/review.js";
import { lessonStatus, lessonStatusTitle, lineLabel, locationLabel, threadView } from "./modules.mjs";
import type { ReplyComposerState, ThreadApproval, ThreadViewContext } from "../src/web/thread-view.mjs";

const emptyComposer: ReplyComposerState = {
    draft: "", imageIds: [], open: false, batching: false, pending: false, sending: false, uploading: false,
};

function context(overrides: Partial<ThreadViewContext> = {}): ThreadViewContext {
    return {
        placedThreadIds: [],
        showLocationThreadIds: [],
        collapsedThreadIds: [],
        expandedThreadIds: [],
        pendingStatuses: {},
        pendingUsefulnessThreadIds: [],
        approvingThreadIds: [],
        approvals: {},
        busy: null,
        now: Date.parse("2026-01-01T00:00:00Z"),
        replyComposers: {},
        lessons: [],
        ...overrides,
    };
}

function thread(overrides: Partial<ReviewThread> = {}): ReviewThread {
    return {
        threadId: "t1",
        kind: "line",
        status: "active",
        author: "user",
        createdAt: "2026-01-01T00:00:00Z",
        anchor: null,
        location: {
            revisionId: "r1", path: "src/a.ts", side: "new", startLine: 10, endLine: 12, state: "current",
        },
        messages: [],
        ...overrides,
    };
}

function lesson(overrides: Partial<Lesson> = {}): Lesson {
    return {
        lessonId: "l1",
        reviewId: "r1",
        threadId: "t1",
        messageId: "m1",
        scope: "repo",
        rule: "Prefer clear names.",
        savedTo: null,
        createdAt: "2026-01-01T00:00:00Z",
        ...overrides,
    };
}

test("Discussion view owns location, status labels and collapse defaults", () => {
    const outdated = thread({
        location: { revisionId: "r2", path: "src/a.ts", side: "new", startLine: 20, endLine: 22, state: "outdated" },
        anchor: { revisionId: "r1", path: "src/a.ts", side: "new", startLine: 10, endLine: 12, selectedLines: ["old code"] },
    });

    assert.equal(lineLabel(outdated.location), "L20–22");
    assert.equal(locationLabel(outdated), "src/a.ts L20–22");
    const view = threadView(outdated, context());
    assert.equal(view.defaultCollapsed, true);
    assert.equal(view.collapsed, true);
    assert.deepEqual(view.anchorChange, { label: "Outdated", note: "The commented code changed or was removed" });
    assert.deepEqual(view.originalCode, { revisionId: "r1", lines: "L10–12", selectedLines: ["old code"] });
    assert.deepEqual(view.status.options.map(({ value, label }) => [value, label]), [
        ["active", "active"], ["resolved", "resolved"], ["wontfix", "won't fix"], ["closed", "closed"],
    ]);

    const draft: ReplyComposerState = { ...emptyComposer, draft: "unfinished" };
    const withDraft = threadView(outdated, context({ replyComposers: { t1: draft } }));
    assert.equal(withDraft.defaultCollapsed, false);
    assert.equal(withDraft.collapsed, false);
    assert.equal(withDraft.hasDraftReply, true);
    assert.equal(withDraft.composer.open, true);
});

test("Discussion view derives delivery notices and retry actions from delivery state", () => {
    const value = thread({
        messages: [
            { messageId: "draft", author: "user", body: "", createdAt: "", delivery: { state: "draft" } },
            { messageId: "queued", author: "user", body: "", createdAt: "", delivery: { state: "queued", queuedAt: "2025-12-31T23:57:59Z" } },
            { messageId: "processing", author: "user", body: "", createdAt: "", delivery: { state: "processing", parallel: true, parallelPhase: "applying" } },
            { messageId: "failed", author: "user", body: "", createdAt: "", delivery: { state: "failed", error: "Host unavailable" } },
            { messageId: "replied", author: "user", body: "", createdAt: "", delivery: { state: "replied" } },
        ],
    });
    const view = threadView(value, context({ busy: false }));

    assert.deepEqual(view.pendingDeliveries.map(({ messageId, text, actions }) => [messageId, text, actions]), [
        ["draft", "Draft", [{ action: "send-draft", label: "Send now" }, { action: "discard-draft", label: "Discard" }]],
        ["queued", "Queued for Copilot", [{ action: "retry", label: "Resend" }]],
        ["processing", "Applying change…", []],
        ["failed", "Delivery failed", [{ action: "retry", label: "Retry" }]],
    ]);
    assert.equal(view.messages[3]?.delivery?.title, "Host unavailable");
});

test("Discussion view derives finding actions, usefulness state, and triage", () => {
    const value = thread({
        agentReview: {
            runId: "run1",
            revisionId: "r1",
            model: "reviewer",
            category: "bug",
            assessment: "confirmed",
            severity: "required",
            usefulness: "useful",
            evidence: { source: "requirement", baseline: "compared", validation: "tested" },
            triage: { decision: "fix", reason: "The defect is confirmed." },
        },
    });
    const approval: ThreadApproval = { state: "revalidate", reason: "Reviewed on r1; current code is r2" };
    const view = threadView(value, context({
        currentRevisionId: "r2",
        approvals: { t1: approval },
        pendingUsefulnessThreadIds: ["t1"],
    }));

    assert.deepEqual(view.findingBadges.map(({ text }) => text), ["reviewer / bug", "Confirmed", "Required"]);
    assert.deepEqual(view.triage, { label: "Recommend fixing", reason: "The defect is confirmed." });
    assert.equal(view.findingActions?.approval.label, "Recheck & apply");
    assert.equal(view.findingActions?.approval.enabled, true);
    assert.equal(view.findingActions?.approval.revalidate, true);
    assert.deepEqual(view.findingActions?.usefulness.map(({ value, pressed, pending }) => [value, pressed, pending]), [
        ["useful", true, true], ["not-useful", false, true],
    ]);
    assert.equal(view.statusAction, null);
});

test("Discussion view disables pending and blocked finding actions", () => {
    const value = thread({
        agentReview: {
            runId: "run1",
            revisionId: "r1",
            model: "reviewer",
            category: "bug",
            assessment: "confirmed",
            severity: "required",
            evidence: { source: "requirement", baseline: "compared", validation: "tested" },
        },
    });
    const pending = threadView(value, context({
        approvals: { t1: { state: "ready", reason: "Evidence is complete." } },
        approvingThreadIds: ["t1"],
        pendingUsefulnessThreadIds: ["t1"],
    }));

    assert.equal(pending.findingActions?.approval.enabled, false);
    assert.equal(pending.findingActions?.approval.pending, true);
    assert.equal(pending.findingActions?.usefulness.every(({ pending: isPending }) => isPending), true);

    const blocked = threadView(value, context({
        approvals: { t1: { state: "blocked", reason: "The finding is not confirmed." } },
    }));
    assert.equal(blocked.findingActions?.approval.enabled, false);
    assert.equal(blocked.findingActions?.approval.note, "The finding is not confirmed.");
});

test("Discussion message view derives author, outcome, evidence, and lesson controls", () => {
    const saved = lesson({ status: "saved", savedTo: "AGENTS.md", sourceMessageId: "m-user" });
    const proposed = lesson({ lessonId: "l2", messageId: "m-agent", status: "proposed", scope: "personal" });
    const value = thread({
        messages: [
            {
                messageId: "m-agent", author: "agent", body: "Applied the fix.", createdAt: "",
                reviewIntent: "auto-approve", outcome: "addressed", verification: "Tests passed.", lessonIds: ["l2"],
            },
            { messageId: "m-user", author: "user", body: "Thanks.", createdAt: "" },
        ],
    });
    const view = threadView(value, context({ lessons: [saved, proposed] }));
    const [agentMessage, userMessage] = view.messages;

    assert.equal(agentMessage?.avatar, "AI");
    assert.equal(agentMessage?.speaker, "Automatic fix policy");
    assert.equal(agentMessage?.outcome, "addressed");
    assert.equal(agentMessage?.verification, "Tests passed.");
    assert.deepEqual(agentMessage?.lessons.map(({ status, statusTitle, canSave }) => [status, statusTitle, canSave]), [
        ["proposed", "Proposed by Copilot and not saved yet.", true],
    ]);
    assert.equal(userMessage?.savedLesson, true);
    assert.equal(lessonStatus(saved), "saved");
    assert.equal(lessonStatusTitle(lessonStatus(saved)), "Saved as a guideline for future work.");
});
