import { test } from "node:test";
import assert from "node:assert/strict";
import type { FindingMetadata, Lesson, Review, ReviewThread } from "../types/review.js";
import { lessonStatus, lessonStatusTitle, lineLabel, locationLabel, overviewViewModel, threadView } from "./modules.mjs";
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

test("Overview separates current work from history only on a known empty diff", () => {
    const overall = thread({ threadId: "overall", kind: "overview", location: null });
    const outside = thread({ threadId: "outside" });
    const closed = thread({ threadId: "closed", status: "resolved" });
    const description = { body: "Note", revisionId: "r1", version: 1, updatedAt: overall.createdAt };
    const review: Review = {
        schema: 1, reviewId: "review", repoRoot: "C:\\repo", branch: "feature", title: "feature",
        base: "main", paths: [], exclude: [], includeUntracked: false, contextLines: 3,
        scope: "pending", currentRevisionId: "r2", revisions: [], threads: [overall, outside, closed],
        lessons: [], git: null, createdAt: overall.createdAt, description,
    };
    const state = { context: context(), hasOverviewDraft: false, fileCount: 0 };
    const empty = overviewViewModel(review, state);
    assert.equal(empty.description, null);
    assert.deepEqual(empty.overall, [overall]);
    assert.deepEqual(empty.unplaced, [outside]);
    assert.equal(empty.active, null);
    assert.deepEqual(empty.done, []);
    assert.equal(empty.showComposer, false);
    for (const fileCount of [undefined, 1]) {
        const visible = overviewViewModel(review, { ...state, fileCount });
        assert.equal(visible.description?.body, description.body);
        assert.deepEqual(visible.active, [outside]);
        assert.deepEqual(visible.done, [closed]);
    }
    const current = overviewViewModel({ ...review, threads: [], currentRevisionId: "r1" }, { ...state, hasOverviewDraft: true });
    assert.equal(current.description?.body, description.body);
    assert.ok(current.showDiscussion && current.showComposer);
});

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

function finding(overrides: Partial<FindingMetadata> = {}): FindingMetadata {
    return {
        runId: "run1",
        revisionId: "r1",
        model: "reviewer",
        category: "bug",
        assessment: "confirmed",
        severity: "required",
        evidence: { source: "requirement", baseline: "compared", validation: "tested" },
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

test("Discussion placement and location links are independent of moved and outdated anchors", () => {
    const value = thread();
    const placed = threadView(value, context({ placedThreadIds: ["t1"] }));
    assert.equal(placed.applicability, null);
    assert.equal(placed.showLocation, false);

    const outside = threadView(value, context({ showLocationThreadIds: ["t1"] }));
    assert.deepEqual(outside.applicability, {
        label: "Not in diff", title: "This location is not part of the current diff",
    });
    assert.equal(outside.showLocation, true);

    const moved = threadView(thread({
        anchor: { revisionId: "r0", path: "src/a.ts", side: "new", startLine: 2, endLine: 4 },
    }), context());
    assert.deepEqual(moved.movedLocation, {
        text: "(originally L2–4 in r0)", title: "Line numbers changed since r0",
    });
    assert.equal(moved.originalCode, null);
    assert.equal(moved.anchorChange, null);

    assert.equal(threadView(thread({ kind: "overview" }), context()).location, "Overall");
    assert.equal(threadView(thread({ kind: "file" }), context()).location, "src/a.ts");
    const oldSide = threadView(thread({
        kind: "change",
        location: { revisionId: "r1", path: "src/a.ts", side: "old", startLine: 3, endLine: 3, state: "current" },
    }), context());
    assert.equal(oldSide.kindLabel, "change");
    assert.equal(oldSide.location, "src/a.ts L3 (old)");
});

test("Discussion collapse overrides preserve defaults, explicit choices, and unfinished replies", () => {
    for (const status of ["active", "resolved", "wontfix", "closed"] as const) {
        const value = thread({ status });
        assert.equal(threadView(value, context()).collapsed, status !== "active");
        assert.equal(threadView(value, context({ expandedThreadIds: ["t1"] })).collapsed, false);
        assert.equal(threadView(value, context({
            expandedThreadIds: ["t1"], collapsedThreadIds: ["t1"],
        })).collapsed, true);

        const reply = { ...emptyComposer, imageIds: ["image"] };
        const withDraft = threadView(value, context({ replyComposers: { t1: reply } }));
        assert.equal(withDraft.hasDraftReply, true);
        assert.equal(withDraft.collapsed, false);
        assert.equal(threadView(value, context({
            replyComposers: { t1: reply }, collapsedThreadIds: ["t1"],
        })).collapsed, true);
    }

    const value = thread({
        location: { revisionId: "r2", path: "src/a.ts", side: "new", startLine: 10, endLine: 12, state: "outdated" },
        agentReview: finding(),
    });
    const view = threadView(value, context());
    assert.equal(view.collapsed, false);
    assert.deepEqual(view.anchorChange, {
        label: "Original code changed",
        note: "The commented code changed or was removed; this does not establish whether the finding still applies",
    });
    assert.equal(view.applicability, null);
});

test("Discussion reply mode opens for drafts and in-flight work without changing delivery mode", () => {
    const value = thread();
    assert.equal(threadView(value, context()).composer.open, false);
    const openStates: Partial<ReplyComposerState>[] = [
        { open: true }, { draft: "reply" }, { imageIds: ["image"] }, { pending: true }, { uploading: true },
    ];
    for (const state of openStates) {
        const view = threadView(value, context({
            currentRevisionId: "r2",
            replyComposers: { t1: { ...emptyComposer, batching: true, ...state } },
        }));
        assert.equal(view.composer.open, true);
        assert.equal(view.composer.batching, true);
        assert.equal(view.composer.key, "reply:t1");
        assert.equal(view.composer.revisionId, "r2");
    }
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

test("Discussion delivery only offers stale-queue resend after two minutes while idle", () => {
    const now = context().now;
    const value = thread({
        messages: [{
            messageId: "queued", author: "user", body: "Please check.", createdAt: "",
            delivery: { state: "queued", queuedAt: new Date(now - 120000).toISOString() },
        }],
    });
    const notice = (busy: boolean | null, time: number) =>
        threadView(value, context({ busy, now: time })).messages[0]?.delivery;

    assert.deepEqual(notice(false, now)?.actions, []);
    assert.deepEqual(notice(false, now + 1)?.actions, [{ action: "retry", label: "Resend" }]);
    assert.deepEqual(notice(true, now + 1)?.actions, []);
    assert.deepEqual(notice(null, now + 1)?.actions, []);
});

test("Discussion delivery distinguishes parallel phases, transport failures, and completed replies", () => {
    const value = thread({
        messages: [
            { messageId: "none", author: "user", body: "", createdAt: "" },
            { messageId: "saving", author: "user", body: "", createdAt: "", delivery: { state: "saving" } },
            { messageId: "serial", author: "user", body: "", createdAt: "", delivery: { state: "processing" } },
            { messageId: "analyzing", author: "user", body: "", createdAt: "", delivery: { state: "processing", parallel: true } },
            { messageId: "ready", author: "user", body: "", createdAt: "", delivery: { state: "processing", parallel: true, parallelPhase: "ready" } },
            { messageId: "no-reply", author: "user", body: "", createdAt: "", delivery: { state: "no-reply" } },
            { messageId: "error", author: "user", body: "", createdAt: "", delivery: { state: "no-reply", error: "Stopped" } },
            { messageId: "replied", author: "user", body: "", createdAt: "", delivery: { state: "replied" } },
        ],
    });
    const view = threadView(value, context());
    assert.deepEqual(view.messages.map(({ delivery }) => delivery?.text ?? null), [
        null, "Sending to Copilot…", "Copilot is working…", "Analyzing comment…", "Waiting to apply",
        "No reply", "Processing failed", "✓ Replied",
    ]);
    assert.deepEqual(view.pendingDeliveries.map(({ messageId }) => messageId), [
        "saving", "serial", "analyzing", "ready", "no-reply", "error",
    ]);
    assert.equal(view.messages[5]?.delivery?.title, "Copilot finished without replying in this thread");
    assert.equal(view.messages[6]?.delivery?.title, "Stopped");
    assert.deepEqual(view.messages[5]?.delivery?.actions, [{ action: "retry", label: "Resend" }]);
});

test("Discussion view derives finding actions, usefulness state, and triage", () => {
    const value = thread({
        agentReview: finding({
            usefulness: "useful",
            triage: { decision: "fix", reason: "The defect is confirmed." },
        }),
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
    const value = thread({ agentReview: finding() });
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

test("Discussion actions render each approval state and keep manual status actions separate", () => {
    const value = thread({ agentReview: finding() });
    for (const [state, label, enabled, note] of [
        ["ready", "Approve", true, null],
        ["revalidate", "Recheck & apply", true, "reason"],
        ["approved", "Approved", false, null],
        ["addressed", "Addressed", false, null],
        ["closed", "Approve", false, null],
        ["outdated", "Approve", false, "reason"],
        ["blocked", "Approve", false, "reason"],
    ] as const) {
        const actions = threadView(value, context({
            approvals: { t1: { state, reason: "reason" } },
        })).findingActions;
        assert.equal(actions?.approval.label, label);
        assert.equal(actions?.approval.enabled, enabled);
        assert.equal(actions?.approval.note, note);
        assert.equal(actions?.approval.revalidate, state === "revalidate");
        assert.equal(actions?.discuss.enabled, true);
    }

    const manual = threadView(thread(), context());
    assert.equal(manual.findingActions, null);
    assert.deepEqual(manual.findingBadges, []);
    assert.equal(manual.findingEvidence, null);
    assert.equal(manual.statusAction?.label, "Resolve");
});

test("Discussion status and triage actions reflect their current and pending state", () => {
    for (const status of ["active", "resolved", "wontfix", "closed"] as const) {
        const value = thread({ status });
        const view = threadView(value, context());
        assert.equal(view.statusAction?.target, status === "active" ? "resolved" : "active");
        assert.equal(view.statusAction?.label, status === "active" ? "Resolve" : "Reactivate");
        assert.equal(view.statusBadge?.label ?? null, status === "active" ? null : status === "wontfix" ? "won't fix" : status);
        const pending = threadView(value, context({ pendingStatuses: { t1: "active" } }));
        assert.equal(pending.status.pending, true);
        assert.equal(pending.statusAction?.pending, true);
        assert.equal(pending.statusAction?.label, "Reactivating…");
    }
    const resolving = threadView(thread({ agentReview: finding() }), context({ pendingStatuses: { t1: "resolved" } }));
    assert.equal(resolving.statusAction, null);
    assert.equal(resolving.findingActions?.status.pending, true);
    assert.equal(resolving.findingActions?.status.label, "Resolving…");

    assert.equal(threadView(thread(), context()).triage, null);
    for (const [decision, label] of [["ask", "Needs your input"], ["fix", "Recommend fixing"], ["skip", "Skip"]] as const) {
        assert.deepEqual(threadView(thread({
            agentReview: finding({ triage: { decision, reason: "assessment" } }),
        }), context()).triage, { label, reason: "assessment" });
    }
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

test("Discussion message view keeps lesson references in message order and skips missing IDs", () => {
    const value = thread({
        messages: [{
            messageId: "m1", author: "agent", body: "Refined the guidelines.", createdAt: "",
            lessonIds: ["b", "missing", "a"],
        }],
    });
    const view = threadView(value, context({
        lessons: [lesson({ lessonId: "a" }), lesson({ lessonId: "b" })],
    }));

    assert.deepEqual(view.messages[0]?.lessons.map(({ lesson: item }) => item.lessonId), ["b", "a"]);
});

test("Discussion evidence preserves contributor and vote order and belongs only to the first message", () => {
    const evidence = { source: "requirement", baseline: "", validation: "checked" };
    const view = threadView(thread({
        agentReview: finding({
            evidence,
            contributions: [
                {
                    model: "model-b", body: "First report", assessment: "confirmed", severity: "optional", evidence,
                    anchor: { revisionId: "r1", path: "src/a.ts", side: "old", startLine: 2, endLine: 3 },
                },
                { model: "model-a", body: "Second report", evidence },
            ],
            votes: [
                { model: "model-b", decision: "agree", severity: "required", discussion: "discussion", rationale: "reason" },
                { model: "model-a", decision: "agree", discussion: "older vote", rationale: "legacy" },
            ],
        }),
        messages: [
            { messageId: "first", author: "agent", body: "Finding", createdAt: "" },
            { messageId: "reply", author: "user", body: "Question", createdAt: "" },
        ],
    }), context());
    const sections = [
        { label: "Source / requirement", text: "requirement" },
        { label: "Baseline comparison", text: "" },
        { label: "Validation / limits", text: "checked" },
    ];
    assert.deepEqual(view.findingEvidence?.sections, sections);
    assert.deepEqual(view.findingEvidence?.contributions, [
        {
            model: "model-b", assessment: "confirmed", severity: "optional", anchor: "src/a.ts · old L2–3",
            body: "First report", evidence: sections,
        },
        {
            model: "model-a", assessment: null, severity: null, anchor: null,
            body: "Second report", evidence: sections,
        },
    ]);
    assert.deepEqual(view.findingEvidence?.votes, [
        { model: "model-b", decision: "agree", severity: "required", discussion: "discussion", rationale: "reason" },
        { model: "model-a", decision: "agree", severity: null, discussion: "older vote", rationale: "legacy" },
    ]);
    assert.equal(view.findingBadges[0]?.text, "model-b, model-a / bug");
    assert.equal(view.messages[0]?.findingEvidence, view.findingEvidence);
    assert.equal(view.messages[1]?.findingEvidence, null);
});

test("Discussion saved-lesson badges require the matching user message and a saved destination", () => {
    const source = { messageId: "learn", author: "user", body: "/learn", createdAt: "" } as const;
    const saved = lesson({
        sourceMessageId: "learn", status: "saved", savedTo: ".github/copilot-instructions.md",
    });
    const view = (lessons: Lesson[]) => threadView(thread({
        messages: [source, { ...source, messageId: "approval" }, { ...source, author: "agent" }],
    }), context({ lessons }));

    assert.deepEqual(view([saved]).messages.map(({ savedLesson }) => savedLesson), [true, false, false]);
    assert.equal(view([{ ...saved, status: "proposed", savedTo: null }]).messages[0]?.savedLesson, false);
    assert.equal(view([{ ...saved, savedTo: null }]).messages[0]?.savedLesson, false);
    assert.equal(view([{ ...saved, status: undefined }]).messages[0]?.savedLesson, false);
});

test("Discussion lesson controls distinguish legacy saved, proposed, and declined guidelines", () => {
    const lessons = [
        lesson({ lessonId: "legacy", savedTo: "AGENTS.md" }),
        lesson({ lessonId: "saved", status: "saved" }),
        lesson({ lessonId: "repo", status: "proposed", scope: "repo" }),
        lesson({ lessonId: "personal", status: "proposed", scope: "personal" }),
        lesson({ lessonId: "declined", status: "declined" }),
    ];
    const view = threadView(thread({
        messages: [{
            messageId: "m", author: "agent", body: "Guidelines", createdAt: "",
            lessonIds: lessons.map(({ lessonId }) => lessonId),
        }],
    }), context({ lessons }));
    assert.deepEqual(view.messages[0]?.lessons.map(({ status, canSave }) => [status, canSave]), [
        ["saved", false], ["saved", false], ["proposed", true], ["proposed", true], ["declined", false],
    ]);
});

test("Discussion messages distinguish user, agent, and automatic-policy authors", () => {
    const view = threadView(thread({
        messages: [
            { messageId: "user", author: "user", body: "Question", createdAt: "", outcome: "fixed" },
            { messageId: "agent", author: "agent", body: "Answer", createdAt: "", outcome: "fixed", verification: "checked" },
            { messageId: "policy", author: "user", body: "Approved", createdAt: "", reviewIntent: "auto-approve" },
        ],
    }), context());
    assert.deepEqual(view.messages.map(({ avatar, speaker, outcome, verification }) => [avatar, speaker, outcome, verification]), [
        ["Me", "You", null, null],
        ["AI", "Copilot", "fixed", "checked"],
        ["AI", "Automatic fix policy", null, null],
    ]);
});
