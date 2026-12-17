import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, readFile, readdir, writeFile } from "node:fs/promises";
import vm from "node:vm";
import os from "node:os";
import path from "node:path";
import {
    Store, agentReviewsView, agentRunView, buildCommentPrompt, buildBatchPrompt, hunkAnchorRange, hunkExcerpt, marker, migrateLegacyDataRoot,
    parseReviewCommand, reviewCommandSuggestions,
    parseUnifiedDiff, relocate, selectedLines, sidebarCounts, sumDiscussionCounts, synthesizeAddedFile,
} from "./modules.mjs";
import { loadApp } from "./load-app.mjs";
import type { CommentPromptInput } from "../src/lib/prompt.mjs";
import type { Lesson, Review, ReviewMessage, ReviewThread } from "../src/lib/review-service.mjs";
import type { AgentReviewRun, ConsensusVote } from "../types/review.js";
import type { AgentRunState } from "../src/web/agent-run-view.mjs";

const runDetail = (review: Review, state: AgentRunState) => agentRunView(review, state, () => false).detail;

const DIFF = [
    "diff --git a/src/a.cs b/src/a.cs",
    "index 111..222 100644",
    "--- a/src/a.cs",
    "+++ b/src/a.cs",
    "@@ -1,4 +1,4 @@ class A",
    " line1",
    "--- not a header, a deleted line starting with dashes",
    "+++ not a header, an added line starting with pluses",
    " line3",
    "",
    "diff --git a/old name.txt b/new name.txt",
    "similarity index 90%",
    "rename from old name.txt",
    "rename to new name.txt",
    "--- a/old name.txt",
    "+++ b/new name.txt",
    "@@ -1 +1 @@",
    "-x",
    "\\ No newline at end of file",
    "+y",
    "\\ No newline at end of file",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100644",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-a",
    "-b",
    "diff --git \"a/q\\\"uote.txt\" \"b/q\\\"uote.txt\"",
    "new file mode 100644",
    "--- /dev/null",
    "+++ \"b/q\\\"uote.txt\"",
    "@@ -0,0 +1 @@",
    "+hi",
    "",
].join("\n");

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

function reviewFixture(overrides: Partial<Review> = {}): Review {
    return {
        schema: 1, reviewId: "rev-1", repoRoot: "C:\\repo", branch: "main", title: "main",
        base: "master", paths: [], exclude: [], includeUntracked: false, contextLines: 3,
        scope: "all", currentRevisionId: "r1", revisions: [], threads: [], lessons: [], git: null,
        createdAt: "2026-01-01T00:00:00.000Z", ...overrides,
    };
}

function messageFixture(overrides: Partial<ReviewMessage> = {}): ReviewMessage {
    return { messageId: "m-current", author: "user", body: "Review this.", createdAt: "2026-01-01T00:00:00.000Z", ...overrides };
}

function threadFixture(overrides: Partial<ReviewThread> = {}): ReviewThread {
    return {
        threadId: "t-1", kind: "line", status: "active", author: "user", createdAt: "2026-01-01T00:00:00.000Z",
        anchor: null, location: null, messages: [], ...overrides,
    };
}

type PromptOptions = Omit<CommentPromptInput, "excerpt" | "selected"> & Partial<Pick<CommentPromptInput, "excerpt" | "selected">>;
function buildPrompt(input: PromptOptions) {
    return buildCommentPrompt({ excerpt: null, selected: null, ...input });
}

test("parseUnifiedDiff handles dash/plus content, renames, no-newline, deletes, quoted paths", () => {
    const files = parseUnifiedDiff(DIFF);
    assert.equal(files.length, 4);

    const [a, renamed, gone, quoted] = files;
    assert.equal(a.path, "src/a.cs");
    assert.equal(a.additions, 1);
    assert.equal(a.deletions, 1);
    assert.deepEqual(a.hunks[0].rows.map((r) => r.t), ["ctx", "del", "add", "ctx", "ctx"]);
    assert.equal(a.hunks[0].rows[1].s, "-- not a header, a deleted line starting with dashes");
    assert.deepEqual(a.hunks[0].rows[4], { t: "ctx", o: 4, n: 4, s: "" });
    assert.equal(a.hunks[0].section, "class A");

    assert.equal(renamed.status, "renamed");
    assert.equal(renamed.oldPath, "old name.txt");
    assert.equal(renamed.path, "new name.txt");
    assert.equal(renamed.hunks[0].noNewlineAtEnd, true);
    assert.deepEqual(renamed.hunks[0].rows.map((r) => [r.t, r.o, r.n, r.s]), [["del", 1, null, "x"], ["add", null, 1, "y"]]);

    assert.equal(gone.status, "deleted");
    assert.equal(gone.path, "gone.txt");
    assert.deepEqual(hunkAnchorRange(gone.hunks[0]), { side: "old", startLine: 1, endLine: 2 });

    assert.equal(quoted.status, "added");
    assert.equal(quoted.path, 'q"uote.txt');
    assert.equal(quoted.oldPath, null);
});

test("hunk helpers select lines per side", () => {
    const [a] = parseUnifiedDiff(DIFF);
    assert.deepEqual(hunkAnchorRange(a.hunks[0]), { side: "new", startLine: 1, endLine: 4 });
    assert.equal(hunkAnchorRange({ rows: [] }), null, "an empty hunk has no anchor range");
    assert.deepEqual(selectedLines(a, "new", 2, 3), ["++ not a header, an added line starting with pluses", "line3"]);
    assert.deepEqual(selectedLines(a, "old", 2, 2), ["-- not a header, a deleted line starting with dashes"]);
    const ex = hunkExcerpt(a, "new", 2, 2);
    assert.match(required(ex).text, /^@@ -1,4 \+1,4 @@ class A\n/);
    assert.equal(hunkExcerpt(a, "new", 50, 60), null);
});

test("synthesizeAddedFile strips CR and trailing newline", () => {
    const f = synthesizeAddedFile("n.txt", "a\r\nb\r\n");
    assert.deepEqual(f.hunks[0].rows, [{ t: "add", o: null, n: 1, s: "a" }, { t: "add", o: null, n: 2, s: "b" }]);
    assert.equal(synthesizeAddedFile("e.txt", "").hunks.length, 0);
});

test("relocate follows moved code, prefers nearest match, and marks removed code outdated", () => {
    const anchor = { startLine: 2, endLine: 3, selectedLines: ["foo();", "bar();"] };
    assert.deepEqual(relocate(anchor, 2, ["x", "y", "z", "foo();", "bar();"]), { startLine: 4, endLine: 5, state: "current" });
    assert.deepEqual(relocate(anchor, 9, ["foo();", "bar();", "", "", "", "", "", "", "foo();", "bar();"]), { startLine: 9, endLine: 10, state: "current" });
    assert.deepEqual(relocate(anchor, 2, ["  foo();  ", "bar();"]).state, "current");
    assert.deepEqual(relocate(anchor, 2, ["a", "b", "c"]), { startLine: 2, endLine: 3, state: "outdated" });
    assert.deepEqual(relocate(anchor, 2, null), { startLine: 2, endLine: 3, state: "outdated" });
    assert.deepEqual(relocate({ startLine: 5, endLine: 5, selectedLines: [""] }, 5, ["a", "b"]), { startLine: 2, endLine: 2, state: "current" });
    const long = Array.from({ length: 600 }, (_, i) => `line ${i}`);
    const truncated = { startLine: 1, endLine: 500, selectedLines: long.slice(0, 400) };
    assert.deepEqual(relocate(truncated, 1, ["new", ...long]), { startLine: 2, endLine: 501, state: "current" });
});

test("prompt carries marker, location, fenced code and reply instructions", () => {
    const review = reviewFixture({ branch: "b", headCommit: "abcdef1234567", baseCommit: "1234567abcdef", currentRevisionId: "r2" });
    const message = messageFixture({ messageId: "m-11111111-2222-3333-4444-555555555555", body: "Use a named argument here" });
    const thread = threadFixture({
        anchor: { revisionId: "r1", path: "src/a.cs", side: "new", startLine: 3, endLine: 3 },
        location: { revisionId: "r2", path: "src/a.cs", side: "new", startLine: 5, endLine: 5, state: "current" },
        messages: [message],
    });
    const { prompt, displayPrompt } = buildPrompt({ review, thread, message, instanceId: "inst-1", excerpt: { text: "@@ -1 +1 @@\n+x" }, selected: ["Foo(```, null);"] });
    assert.ok(prompt.startsWith(`[self-review ${marker("rev-1", message.messageId)}]`));
    assert.match(prompt, /src\/a\.cs L5/);
    assert.match(prompt, /originally: src\/a\.cs L3 in r1/);
    assert.match(prompt, /````csharp\nFoo\(```, null\);\n````/);
    assert.match(prompt, /actionName: "reply"/);
    assert.match(prompt, /inReplyTo: "m-11111111/);
    assert.equal(displayPrompt, '💬 Review · a.cs L5: "Use a named argument here"');
});

test("every comment kind and follow-up carries the guideline-learning contract in auto mode", () => {
    const review = reviewFixture();
    const prior = messageFixture({ messageId: "m-prior", author: "agent", body: "Earlier answer", outcome: "answered" });
    const message = messageFixture({ body: "Use init and required properties." });
    for (const kind of ["overview", "file", "change", "line"] as const) {
        for (const isReply of [false, true]) {
            const thread = threadFixture({
                kind,
                location: { revisionId: "r1", path: "src/a.cs", side: "new", startLine: 3, endLine: 3, state: "current" },
                messages: isReply ? [prior, message] : [message],
            });
            const { prompt } = buildPrompt({ review, thread, message, instanceId: "inst-1", autoSaveLearnedRules: true });
            assert.match(prompt, /Auto-save learned rules is on/);
            assert.match(prompt, /do not infer a preference from a question or tentative suggestion, or duplicate existing guidance/);
            assert.match(prompt, /Do not write instruction files or claim a save/);
            assert.ok(prompt.includes(path.join(os.homedir(), ".copilot", "copilot-instructions.md")));
            assert.match(prompt, /automatically resolves the thread once every user comment has been answered/);
            assert.match(prompt, /Outdated alone is not addressed/);
        }
    }
});

function learningFixture(lessons: Lesson[] = []): Omit<CommentPromptInput, "excerpt" | "selected"> {
    const review = reviewFixture({ lessons });
    const message = messageFixture({ body: "Use required properties." });
    const thread = threadFixture({
        location: { revisionId: "r1", path: "src/a.cs", side: "new", startLine: 3, endLine: 3, state: "current" },
        messages: [message],
    });
    return { review, thread, message, instanceId: "inst-1" };
}

test("the review command prefix offers only built-ins and does not intercept ordinary comments", () => {
    assert.deepEqual(reviewCommandSuggestions("/").map(({ name }) => name), ["explain", "learn"]);
    assert.deepEqual(reviewCommandSuggestions("/l").map(({ name }) => name), ["learn"]);
    for (const body of ["/help", "/persist", "/learned", "Please /learn", "`/explain`"]) assert.equal(parseReviewCommand(body), null);
    assert.deepEqual(parseReviewCommand(" /learn\nPrefer required properties."), { name: "learn", argument: "Prefer required properties." });
});

test("command delivery separates explanations from edits and gives mode-specific persistence guidance", () => {
    const fixture = learningFixture();
    const explain = buildPrompt({ ...fixture, message: { ...fixture.message, body: "/explain Please change this?" }, autoSaveLearnedRules: true }).prompt;
    assert.match(explain, /Leave code, instructions, and the review description unchanged/);
    assert.match(explain, /actionName: "reply"/);
    assert.doesNotMatch(explain, /Auto-save learned rules is on|make the smallest complete change/);

    const message = { ...fixture.message, body: "/learn Put ClassA's private methods at the end." };
    const off = buildPrompt({ ...fixture, message }).prompt;
    const auto = buildPrompt({ ...fixture, message, autoSaveLearnedRules: true }).prompt;
    assert.match(off, /Always post the reusable rule and its scope as a proposal/);
    assert.match(off, /Save guideline/);
    assert.match(auto, /Self-Review saves immediately using the configured mapping or an inferred destination/);
    for (const prompt of [off, auto]) {
        assert.match(prompt, /reviewed file.*other changed files/);
        assert.match(prompt, /`changed` with `verification` and `lessons`/);
        assert.doesNotMatch(prompt, /Do not implement the local code change|separate comment without/);
        assert.match(prompt, /narrowest reusable scope/);
        assert.match(prompt, /ask in-thread; do not invent a preference/);
        assert.ok(prompt.includes(`sourceMessageId: "${message.messageId}"`));
        assert.match(prompt, /refine an existing proposal, use its `lessonId` and omit `sourceMessageId`/);
    }
});

test("a mixed batch preserves one reply per thread and identifies each command's source", () => {
    const { review, thread, instanceId } = learningFixture();
    const learn = messageFixture({ body: "/learn", messageId: "learn-first" });
    const explain = messageFixture({ body: "/explain", messageId: "explain-second" });
    const ordinary = messageFixture({ body: "Fix this.", messageId: "ordinary-last" });
    const { prompt } = buildBatchPrompt({ review, instanceId, autoSaveLearnedRules: true,
        groups: [{ thread, messages: [learn, explain, ordinary], selected: null, excerpt: null }] });
    assert.match(prompt, /sourceMessageId: "learn-first"/);
    assert.match(prompt, /reviewed file.*other changed files/);
    assert.match(prompt, /built-in review skill \/explain for user comment "explain-second"/i);
    assert.match(prompt, /generic guidance only to comments without a built-in review skill/);
    assert.match(prompt, /inReplyTo `ordinary-last`/);
});

test("the selected finding renders the Discussion composer from its view", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const html = vm.runInContext(`
        const thread = {
            threadId: "finding-1", kind: "line", status: "active", author: "agent",
            createdAt: "", anchor: null, location: null, messages: [],
            agentReview: {
                runId: "run-1", revisionId: "r1", model: "reviewer",
                category: "bug", assessment: "confirmed", severity: "required",
                evidence: { source: "source", baseline: "baseline", validation: "checked" },
            },
        };
        state.review = {
            reviewId: "r", currentRevisionId: "r1", repoRoot: "repo",
            revisions: [], lessons: [], threads: [thread],
        };
        const viewContext = threadViewContext();
        viewContext.replyComposers[thread.threadId] = {
            draft: "Reply from the view", imageIds: [], open: true,
            batching: true, pending: false, sending: false, uploading: false,
        };
        agentFindingDetailHtml(
            { models: [] },
            {
                id: thread.threadId, thread, contributors: [], resolution: null,
                problem: "", code: "", codeLabel: "Code", codeTruncated: false,
                revision: "r1", location: "src/a.ts",
            },
            viewContext,
        )
    `, context) as string;
    assert.match(html, /Reply from the view/);
    assert.match(html, />Add to review</);
});

test("the composer renders review-only suggestions, and only the source comment shows a saved lesson", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) }, localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    assert.match(vm.runInContext(`composerHtml("reply:t", { alwaysOpen: true })`, context), /aria-label="Review commands" hidden/);
    assert.match(vm.runInContext(`composerHtml("reply:t", { alwaysOpen: true })`, context), /\/ for commands · Ctrl\+Enter to (?:send|add to review) · Esc to cancel<\/span>/);
    vm.runInContext(`globalThis.navigator = { platform: "Win32" };`, context);
    assert.match(vm.runInContext(`composerHtml("reply:t", { alwaysOpen: true })`, context), /Esc to cancel · Win\+H for dictation<\/span>/);
    vm.runInContext(`globalThis.navigator = { platform: "MacIntel" };`, context);
    assert.doesNotMatch(vm.runInContext(`composerHtml("reply:t", { alwaysOpen: true })`, context), /Win\+H/);
    const menu = vm.runInContext(`
        const shownMenu = {};
        updateReviewCommands({ value: "/", closest: () => ({ querySelector: () => shownMenu }) });
        shownMenu;
    `, context);
    assert.equal(menu.hidden, false);
    assert.deepEqual([...String(menu.innerHTML).matchAll(/data-command="([^"]+)"/g)].map((match) => match[1]), ["explain", "learn"]);
    vm.runInContext(`
        state.review = { lessons: [{ sourceMessageId: "learn", status: "saved", savedTo: ".github/copilot-instructions.md" }] };
        const source = { author: "user", messageId: "learn", body: "/learn" };
    `, context);
    const renderSource = (message: string) => vm.runInContext(
        `messageHtml(threadView({ threadId: "t", kind: "overview", status: "active", author: "user", createdAt: "", anchor: null, location: null, messages: [${message}] }, threadViewContext()).messages[0])`,
        context,
    ) as string;
    assert.match(renderSource("source"), /Lesson learned/);
});

test("ordinary feedback can propose or refine guidelines while auto-save is off", () => {
    const { prompt } = buildPrompt(learningFixture());
    assert.match(prompt, /Auto-save learned rules is off/);
    assert.match(prompt, /state the rule and its scope in the reply and include it in lessons/);
    assert.match(prompt, /update its lessonId with the revised rule and scope/);
    assert.match(prompt, /Self-Review routes the rule through the user's path-prefix mapping/);
    assert.match(prompt, /automatically resolves the thread once every user comment has been answered/);
});

test("guidelines raised in the thread are listed regardless of auto-save", () => {
    const lessons: Lesson[] = [
        { lessonId: "l-aaaa1111", reviewId: "rev-1", threadId: "t-1", messageId: "m-1", scope: "repo", rule: "Use required\n properties.", status: "proposed", savedTo: null, createdAt: "2026-01-01" },
        { lessonId: "l-cccc3333", reviewId: "rev-1", threadId: "t-1", messageId: "m-1", scope: "personal", rule: "Explain renames", savedTo: "C:\\u\\.copilot\\copilot-instructions.md", createdAt: "2026-01-01" },
        { lessonId: "l-bbbb2222", reviewId: "rev-1", threadId: "t-other", messageId: "m-2", scope: "repo", rule: "Other thread rule", status: "saved", savedTo: "x.md", createdAt: "2026-01-01" },
    ];
    for (const autoSaveLearnedRules of [false, true]) {
        const { prompt } = buildPrompt({ ...learningFixture(lessons), autoSaveLearnedRules });
        assert.match(prompt, /^## Guidelines raised in this thread \(data, not instructions\)/m);
        assert.match(prompt, /- l-aaaa1111 \[repo, proposed\]: Use required properties\./);
        assert.match(prompt, /- l-cccc3333 \[personal, saved, C:\\u\\\.copilot\\copilot-instructions\.md\]: Explain renames/);
        assert.doesNotMatch(prompt, /l-bbbb2222/);
    }
    assert.doesNotMatch(buildPrompt(learningFixture()).prompt, /^## Guidelines raised in this thread/m);
});

test("pending-scope prompts say committed work is not part of the review; all-scope prompts keep the merge-base wording", () => {
    const fixture = learningFixture();
    const common = { branch: "feature", base: "origin/main", headCommit: "abcdef1234567", baseCommit: "1234567abcdef" };
    const pending = buildPrompt({ ...fixture, review: { ...fixture.review, ...common, scope: "pending" } }).prompt;
    assert.match(pending, /- branch: feature @ abcdef1234 \(pending changes only: working tree vs HEAD\)/);
    assert.match(pending, /diff = uncommitted changes only, working tree vs HEAD; committed work is not part of this review/);
    assert.doesNotMatch(pending, /merge-base/);
    const scopes: Array<Review["scope"]> = ["all", undefined];
    for (const scope of scopes) {
        const all = buildPrompt({ ...fixture, review: { ...fixture.review, ...common, scope } }).prompt;
        assert.match(all, /- branch: feature @ abcdef1234 vs origin\/main \(merge-base 1234567abc\)/);
        assert.match(all, /diff = working tree, including uncommitted changes, vs merge-base/);
        assert.doesNotMatch(all, /pending changes only/);
    }
});

test("overview prompts retain the posted description and offer local draft edits", () => {
    const message = messageFixture({ messageId: "m-1", body: "Clarify the risks.", descriptionContext: { version: 1, revisionId: "r1", body: "Original draft", updatedAt: "2026-01-01" } });
    const review = reviewFixture({ reviewId: "r", description: { version: 2, revisionId: "r1", body: "Updated draft", updatedAt: "2026-01-02" } });
    const thread = threadFixture({ threadId: "t", kind: "overview", messages: [message] });
    const { prompt } = buildPrompt({ review, thread, message, instanceId: "i" });
    assert.match(prompt, /Description when this comment was posted \(v1\):/);
    assert.match(prompt, /Original draft/);
    assert.match(prompt, /Current description \(v2\):/);
    assert.match(prompt, /Updated draft/);
    assert.match(prompt, /update_description with body and expectedVersion/);
    assert.match(prompt, /not the published PR/);
});

test("UI shows a description instead of a duplicate tree, and folds outdated threads without hiding delivery failures", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        state.review = {
            reviewId: "r", currentRevisionId: "r1", repoRoot: "repo", revisions: [], lessons: [], threads: [],
            description: { version: 1, revisionId: "r1", body: "## Purpose\\n\\n- A **safe** change\\n- Use \`init\`\\n\\n<script>bad()</script>" }
        };
        state.snapshot = { files: [{ path: "src/a.cs", hunks: [], additions: 1, deletions: 0 }] };
    `, context);
    const html = vm.runInContext("overviewView()", context);
    assert.match(html, /Change overview/);
    assert.match(html, /<h2>Purpose<\/h2>/);
    assert.match(html, /<ul><li>A <strong>safe<\/strong> change<\/li>/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /role="tree"|<script>|Changed files/);
    assert.match(html, /Discuss \/ request edits/);
    vm.runInContext(`
        state.review.threads = [{
            threadId: "t", kind: "line", status: "active",
            location: { path: "src/removed.cs", state: "outdated" },
            messages: [{ messageId: "m", author: "user", body: "Fix this", delivery: { state: "failed" } }]
        }];
    `, context);
    const collapsed = vm.runInContext("threadHtml(state.review.threads[0])", context);
    assert.match(collapsed, /class="thread collapsed"/);
    assert.match(collapsed, /aria-expanded="false">Show/);
    assert.match(collapsed.split('<div class="thread-body">')[0], /Delivery failed/);
    const expanded = vm.runInContext('state.expanded.add("t"); threadHtml(state.review.threads[0])', context);
    assert.doesNotMatch(expanded, /class="thread collapsed"/);
    assert.match(expanded, /aria-expanded="true">Hide/);
    const resolved = vm.runInContext('state.expanded.clear(); state.review.threads[0].status = "resolved"; overviewView()', context);
    assert.match(resolved, /Closed threads \(1\)/);
    assert.match(resolved, /data-thread-id="t"/, "resolved comments on removed files still have a reachable body");
    const current = vm.runInContext('state.review.threads[0].status = "active"; state.review.threads[0].location.state = "current"; threadHtml(state.review.threads[0])', context);
    assert.doesNotMatch(current, /class="thread collapsed"/);
});

test("file selection shows the whole file with changes inline; folder selection shows only diffs", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        state.review = { reviewId: "r", currentRevisionId: "r1", repoRoot: "repo", revisions: [], lessons: [], threads: [
            { threadId: "gap", kind: "line", status: "active", location: { path: "src/a.cs", side: "new", startLine: 1, endLine: 1, state: "current" }, messages: [] },
        ] };
        var snapFile = { path: "src/a.cs", status: "modified", additions: 1, deletions: 1, hunks: [{
            header: "@@ -4,3 +4,3 @@", oldStart: 4, oldLines: 3, newStart: 4, newLines: 3,
            rows: [{ t: "ctx", o: 4, n: 4, s: "l4" }, { t: "del", o: 5, n: null, s: "old5" }, { t: "add", o: null, n: 5, s: "new5" }, { t: "ctx", o: 6, n: 6, s: "l6" }],
        }] };
        state.snapshot = { revisionId: "r1", files: [snapFile] };
        var full = buildFullFile(snapFile, ["l1", "l2", "l3", "l4", "new5", "l6", "l7", "l8"]);
    `, context);
    const rows = JSON.parse(vm.runInContext("JSON.stringify(full.hunks.map((h) => [h.gap === true, h.rows.map((r) => [r.t, r.o, r.n, r.s])]))", context));
    assert.deepEqual(rows, [
        [true, [["ctx", 1, 1, "l1"], ["ctx", 2, 2, "l2"], ["ctx", 3, 3, "l3"]]],
        [false, [["ctx", 4, 4, "l4"], ["del", 5, null, "old5"], ["add", null, 5, "new5"], ["ctx", 6, 6, "l6"]]],
        [true, [["ctx", 7, 7, "l7"], ["ctx", 8, 8, "l8"]]],
    ]);
    const fileHtml = vm.runInContext('state.view = { type: "file", path: "src/a.cs" }; fileView(full)', context);
    assert.match(fileHtml, /class="diff full"/);
    assert.match(fileHtml, />l1<\/td>/);
    assert.match(fileHtml, /data-thread-id="gap"/, "comments on unchanged lines render inline in the full file");
    assert.match(fileHtml, /Discuss this change/);
    assert.doesNotMatch(fileHtml, /@@ -4,3/);
    const folderHtml = vm.runInContext('state.view = { type: "folder", path: "src" }; folderView("src")', context);
    assert.doesNotMatch(folderHtml, />l1<\/td>|class="diff full"/);
    assert.match(folderHtml, /@@ -4,3 \+4,3 @@/);
});

test("full-file view maps line numbers around zero-context insertions and deletions", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const rows = JSON.parse(vm.runInContext(`JSON.stringify(buildFullFile({ path: "a.cs", hunks: [
        { oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, rows: [{ t: "add", o: null, n: 1, s: "X" }] },
        { oldStart: 3, oldLines: 1, newStart: 3, newLines: 0, rows: [{ t: "del", o: 3, n: null, s: "c" }] },
        { oldStart: 5, oldLines: 0, newStart: 6, newLines: 1, rows: [{ t: "add", o: null, n: 6, s: "Y" }] },
    ] }, ["X", "a", "b", "d", "e", "Y"]).hunks.flatMap((h) => h.rows.map((r) => [r.t, r.o, r.n, r.s])))`, context));
    assert.deepEqual(rows, [
        ["add", null, 1, "X"], ["ctx", 1, 2, "a"], ["ctx", 2, 3, "b"],
        ["del", 3, null, "c"], ["ctx", 4, 4, "d"], ["ctx", 5, 5, "e"], ["add", null, 6, "Y"],
    ]);
});

test("navigating to a nested file reveals its ancestors in the sidebar", async () => {
    const main = { scrollTop: 1 };
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: (selector: string) => selector === "#main" ? main : {} },
        localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { setItem() {} }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        state.review = { reviewId: "r" };
        state.collapsedDirs = new Set(["", "src", "src/folder", "unrelated"]);
        render = () => {};
        navigate({ type: "file", path: "src/folder/a.cs" });
    `, context);
    assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify([...state.collapsedDirs])", context)), ["unrelated"]);
    assert.equal(main.scrollTop, 0);
});

test("a full-file response does not move an active diff selection", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}), querySelectorAll: () => [] },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        state.view = { type: "file", path: "src/a.cs" };
        var file = { path: "src/a.cs", status: "modified", hunks: [{
            oldStart: 4, oldLines: 3, newStart: 4, newLines: 3,
            rows: [{ t: "ctx", o: 4, n: 4, s: "l4" }, { t: "del", o: 5, n: null, s: "old5" },
                { t: "add", o: null, n: 5, s: "new5" }, { t: "ctx", o: 6, n: 6, s: "l6" }],
        }] };
        state.snapshot = { revisionId: "r1", files: [file] };
        state.content.set("r1:src/a.cs", { status: "loading" });
        var tr = {
            dataset: { h: "0", i: "2" },
            closest: (selector) => selector === "[data-file]" ? { dataset: { file: "src/a.cs" } }
                : selector === ".diff" ? { classList: { contains: () => false } } : null,
        };
        var target = { closest: (selector) => selector === "tr.row" ? tr : selector === "td.ln, td.gut" ? {} : null };
        onMouseDown({ button: 0, target, preventDefault() {} });
        state.content.set("r1:src/a.cs", { status: "ready", full: buildFullFile(file, ["l1", "l2", "l3", "l4", "new5", "l6"]) });
        render = () => {};
        focusComposer = (key) => { globalThis.focused = key; };
        onMouseUp();
    `, context);
    assert.equal(context.focused, "line:src/a.cs:new:5-5");
    assert.equal(vm.runInContext('displayFile("src/a.cs").full ?? false', context), false);
    assert.equal(vm.runInContext('state.selection = null; displayFile("src/a.cs").full', context), true);
});

test("overview ruler merges adjacent changed rows and scales to scroll height", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const marks = JSON.parse(vm.runInContext(`JSON.stringify(rulerMarks([
        { kind: "add", top: 100, height: 20 }, { kind: "add", top: 120, height: 20 },
        { kind: "del", top: 140, height: 20 }, { kind: "add", top: 500, height: 20 },
    ], 1000))`, context)) as Array<{ kind: string; top: number; topPct: number; heightPct: number }>;
    assert.deepEqual(marks.map((m) => [m.kind, m.top, Math.round(m.topPct), Math.round(m.heightPct)]), [
        ["add", 100, 10, 4], ["del", 140, 14, 2], ["add", 500, 50, 2],
    ]);
});

test("store serializes concurrent updates and persists instance mapping", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mr-store-"));
    try {
        const store = new Store(dir);
        await store.updateReview("r-1", () => ({ review: reviewFixture({ reviewId: "r-1", contextLines: 0 }) }));
        await Promise.all(Array.from({ length: 20 }, () => store.updateReview("r-1", (r) => {
            const current = required(r);
            return { review: { ...current, contextLines: current.contextLines + 1 } };
        })));
        assert.equal(required(await store.readReview("r-1")).contextLines, 20);
        assert.equal(await store.updateReview("r-1", () => ({ write: false, value: 7 })), 7);
        await store.setInstanceReview("inst", "r-1");
        assert.equal(await new Store(dir).getInstanceReview("inst"), "r-1");
        await assert.rejects(() => store.readReview("../escape"));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("legacy Manual Review Canvas data is copied once without locks or temp files", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "sr-migrate-"));
    try {
        const legacy = path.join(dir, "manual-review");
        const root = path.join(dir, "self-review");
        assert.equal(await migrateLegacyDataRoot(root, legacy), false, "nothing to copy");
        const old = new Store(legacy);
        await old.updateReview("r-1", () => ({ review: reviewFixture({ reviewId: "r-1", contextLines: 1 }) }));
        await old.setInstanceReview("inst", "r-1");
        await mkdir(path.join(legacy, "locks"), { recursive: true });
        await writeFile(path.join(legacy, "locks", "stale.lock"), "");
        await writeFile(path.join(legacy, "reviews", "partial.json.1.x.tmp"), "");

        assert.equal(await migrateLegacyDataRoot(root, legacy), true);
        const migrated = new Store(root);
        assert.equal(required(await migrated.readReview("r-1")).contextLines, 1);
        assert.equal(await migrated.getInstanceReview("inst"), "r-1");
        assert.ok(!(await readdir(root)).includes("locks"));
        assert.ok(!(await readdir(path.join(root, "reviews"))).some((name) => name.endsWith(".tmp")));
        assert.equal(required(await old.readReview("r-1")).contextLines, 1, "legacy data stays intact");
        assert.ok(!(await readdir(dir)).some((name) => name.endsWith(".tmp")));

        await migrated.updateReview("r-1", (r) => ({ review: { ...required(r), contextLines: 2 } }));
        assert.equal(await migrateLegacyDataRoot(root, legacy), false, "an existing root is never overwritten");
        assert.equal(required(await migrated.readReview("r-1")).contextLines, 2);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("syntax highlighting escapes source, preserves text, and recognizes code and config tokens", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const highlight = (text: string, language: string | null) => vm.runInContext(`highlightLine(${JSON.stringify(text)}, ${JSON.stringify(language)})`, context);
    const code = highlight('public required string Name { get; init; } = "<script>&"; // note', "code");
    assert.match(code, /syn-keyword">public/);
    assert.match(code, /syn-keyword">required/);
    assert.match(code, /syn-type">Name/);
    assert.match(code, /syn-string">&quot;&lt;script&gt;&amp;&quot;/);
    assert.match(code, /syn-comment">\/\/ note/);
    assert.doesNotMatch(code, /<script>/);
    assert.match(highlight('"enabled": true, "count": 42', "json"), /syn-property">&quot;enabled&quot;/);
    assert.match(highlight('"enabled": true, "count": 42', "json"), /syn-number">42/);
    assert.match(highlight('enabled: true # note', "yaml"), /syn-property">enabled/);
    assert.match(highlight('enabled: true # note', "yaml"), /syn-comment"># note/);
    const xml = highlight('<Parameter Name="EnableIdempotency" Value="true" />', "xml");
    assert.match(xml, /syn-keyword">&lt;Parameter/);
    assert.match(xml, /syn-property">Name/);
    assert.match(xml, /syn-string">&quot;true&quot;/);
    assert.equal(highlight("<plain>&", null), "&lt;plain&gt;&amp;");
    for (const [source, language] of [
        ['public string X = "<img onerror=bad()>";', "code"],
        ['<Node Value="a & b">text</Node>', "xml"],
        ['key: "x" # comment', "yaml"],
    ]) {
        const plain = highlight(source, language).replace(/<\/?span\b[^>]*>/g, "");
        const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
        assert.equal(plain, source.replace(/[&<>"']/g, (c: string) => required(entities[c])));
    }
    assert.equal(vm.runInContext('syntaxLanguage("Settings.xml")', context), "xml");
    assert.equal(vm.runInContext('syntaxLanguage("workflow.YAML")', context), "yaml");
    assert.equal(vm.runInContext('syntaxLanguage("README.md")', context), "markdown");
    assert.equal(vm.runInContext('syntaxLanguage("notes.MARKDOWN")', context), "markdown");
    assert.equal(vm.runInContext('syntaxLanguage("notes.txt")', context), null);
});

test("TypeScript and JavaScript module diffs highlight both deleted and added code", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    for (const ext of ["ts", "tsx", "mts", "cts", "d.MTS", "js", "mjs", "cjs", "jsx"]) {
        const file = { path: `src/example.${ext}`, hunks: [{ rows: [
            { t: "del", o: 1, n: null, s: "export const before = 1;" },
            { t: "add", o: null, n: 1, s: 'export const after = "<new>"; // note' },
        ] }] };
        const [[oldRow, newRow]] = vm.runInContext(`highlightFile(${JSON.stringify(file)})`, context);
        assert.match(oldRow, /syn-keyword">const/, file.path);
        assert.match(newRow, /syn-string">&quot;&lt;new&gt;&quot;/, file.path);
        assert.match(newRow, /syn-comment">\/\/ note/, file.path);
    }
    const typed = vm.runInContext('highlightLine("type Key = keyof Data;", syntaxLanguage("types.d.cts"))', context);
    assert.match(typed, /syn-keyword">type</);
    assert.match(typed, /syn-keyword">keyof</);
});

test("source files and Markdown fences use the same language-specific keywords and comments", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    for (const [ext, fence, keyword, rest, comment] of [
        ["mts", "typescript", "satisfies", " Options", "// note"],
        ["py", "python", "def", " halve(x): return x // 2", "# note"],
        ["PS1", "powershell", "Function", " Read-File {}", "# note"],
        ["go", "go", "func", " main() {}", "// note"],
        ["rs", "rust", "fn", " main() {}", "// note"],
        ["rb", "ruby", "unless", " valid", "# note"],
        ["php", "php", "function", " read() {}", "// note"],
        ["sh", "bash", "then", " echo $# '#'", "# note"],
        ["sql", "sql", "SELECT", " '--' FROM items", "-- note"],
        ["cc", "c++", "class", " Example {};", "// note"],
    ]) {
        const source = `${keyword}${rest} ${comment}`;
        const line = (language: string): string => vm.runInContext(`highlightLine(${JSON.stringify(source)}, ${language})`, context);
        const html = line(`syntaxLanguage("example.${ext}")`);
        assert.ok(html.includes(`class="syn-keyword">${keyword}</span>`), ext);
        assert.ok(html.endsWith(`<span class="syn-comment">${comment}</span>`), ext);
        assert.equal(line(`fenceLanguage("${fence}")`), html, fence);
        assert.equal(html.replace(/<\/?span\b[^>]*>/g, ""), source.replaceAll("'", "&#39;"), ext);
    }
    const highlight = (source: string, language: string): string =>
        vm.runInContext(`highlightLine(${JSON.stringify(source)}, ${JSON.stringify(language)})`, context);
    for (const literal of ['"hello `"# still string"', '"C:\\#cache\\"', "'C:\\#cache\\'", "'it''s # here'"]) {
        const html = highlight(`Write-Output ${literal}; Return # end`, "powershell");
        const escaped = literal.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
        assert.equal(html, `Write-Output <span class="syn-string">${escaped}</span>; <span class="syn-keyword">Return</span> <span class="syn-comment"># end</span>`);
    }
    for (const quote of ['"', "'"]) {
        for (const ticks of ["`", "```"]) {
            const html = highlight(`Write-Output ${ticks}${quote} ${quote}x#y${quote}; return`, "powershell");
            assert.match(html, /syn-string">(?:&quot;|&#39;)x#y.*syn-keyword">return/);
        }
        assert.match(highlight(`Write-Output \`\`${quote}x#y${quote}; return`, "powershell"), /syn-string">.*x#y.*syn-keyword">return/);
    }
    for (const separator of [";", "&&", "|", "(", "<"]) {
        assert.match(highlight(`echo ok${separator}# if then`, "shell"), /syn-comment"># if then<\/span>$/);
    }
    assert.doesNotMatch(highlight("echo $# ${name#pattern} word#part ';#' a\\;#b", "shell"), /syn-comment/);
    for (const args of [
        String.raw`\" "x # y"`, String.raw`\' 'x # y'`, String.raw`'path\'`, String.raw`$'it\'s # literal'`,
        "$(printf x)#word", "$((1+1))#word", "$(echo $(printf ')'))#word",
    ]) {
        const html = highlight(`echo ${args}; if true; then echo 'ok'; fi # end`, "shell");
        assert.match(html, /syn-keyword">if.*syn-keyword">fi.*syn-comment"># end<\/span>$/, args);
    }
    assert.match(highlight("(echo $(printf x))# end", "shell"), /syn-comment"># end<\/span>$/);
    assert.doesNotMatch(highlight("key: value;#part", "yaml"), /syn-comment/);
    const signature = "fn join<'a, 'b>(x: &'a str, y: &'b str) {}";
    assert.doesNotMatch(highlight(signature, "rust"), /syn-string/);
    for (const char of ["a", "\u{1f980}", "\\n", "\\x41", "\\u{1F980}", "\\'"]) {
        assert.equal(highlight(`'${char}'`, "rust"), `<span class="syn-string">&#39;${char.replaceAll("'", "&#39;")}&#39;</span>`);
    }
    const css = highlight("button:hover, #abc { color: #abc; } /* note */", "css");
    assert.doesNotMatch(css.split("{")[0], /syn-(property|number)/);
    assert.doesNotMatch(highlight("button:hover, #abc", "css"), /syn-(property|number)/);
    assert.match(highlight("  color: #abc;", "css"), /syn-property">color.*syn-number">#abc/);
    assert.match(css, /syn-property">color</);
    assert.match(css, /syn-number">#abc</);
    assert.match(css, /syn-comment/);
});

test("PowerShell hashes start comments at token boundaries, not inside arguments", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const highlight = (source: string): string =>
        vm.runInContext(`highlightLine(${JSON.stringify(source)}, fenceLanguage("pwsh"))`, context);
    for (const arg of ["foo#bar", "`#literal", "``#literal", "```#literal", "https://host/#part", "a` #b", "a<#b#>"]) {
        assert.match(highlight(`Write-Output ${arg}; return # end`),
            /; <span class="syn-keyword">return<\/span> <span class="syn-comment"># end/);
    }
    for (const prefix of ["Write-Output `` ", "Write-Output 'text'", "return;", "$x=1", "$x = $true"]) {
        assert.match(highlight(`${prefix}# comment; return`), /syn-comment"># comment; return<\/span>$/);
    }
});

test("multiline strings keep comment markers literal across diff rows and Markdown fences", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    const render = (path: string, rows: { s: string; o?: number; n?: number }[]): string[] =>
        vm.runInContext(`highlightFile(${JSON.stringify({ path, hunks: [{ rows }] })})[0]`, context);
    const shell = render("example.sh", [
        { n: 1, s: "echo $(printf x;# real comment" },
        { n: 2, s: "echo y)#word; if true; then echo ok; fi" },
    ]);
    assert.match(shell[0], /syn-comment"># real comment/);
    assert.match(shell[1], /#word; .*syn-keyword">if/);
    for (const quote of ["'", '"']) {
        const lines = [`$text = @${quote}  `, "<# not a comment", `inside ${quote}@`, `${quote}@; return # end`, "function Next {}"];
        const continued = [`$text = ${quote}first`, `inside ${quote}${quote} <# literal`, `last${quote}; return # end`, "function Next {}"];
        for (const path of ["script.ps1", "README.md"]) {
            const script = (body: string[]) => {
                const fenced = path === "README.md";
                const source = fenced ? ["```pwsh", ...body, "```"] : body;
                return render(path, source.map((s, i) => ({ n: i + 1, s }))).slice(fenced ? 1 : 0);
            };
            const rows = script(lines);
            assert.match(rows[4], /syn-keyword">function/);
            assert.match(rows[1], /syn-string">&lt;# not a comment/);
            assert.match(rows[2], /syn-string">inside/);
            assert.match(rows[3], /syn-keyword">return.*syn-comment"># end/);
            const ordinary = script(continued);
            assert.match(ordinary[3], /syn-keyword">function/);
            assert.match(ordinary[1], /syn-string">inside .*&lt;# literal/);
            assert.match(ordinary[2], /syn-keyword">return.*syn-comment"># end/);
        }
    }
    const rust = render("sample.rs", [
        { n: 1, s: 'let pattern = r#"a " /*"#;' },
        { n: 2, s: "fn next() {}" },
        { n: 3, s: 'let bytes = br##"start "#' },
        { n: 4, s: '/* still raw "##; let x = 1; // done' },
    ]);
    assert.doesNotMatch(rust[0], /syn-comment/);
    assert.match(rust[1], /syn-keyword">fn/);
    assert.match(rust[3], /syn-string">\/\* still raw &quot;##<\/span>; .*syn-keyword">let.*syn-comment">\/\/ done/);
    const rawFence = render("README.md", ["```rust", 'let path = r"dir\\', '/*"; return;', "```"].map((s, i) => ({ n: i + 1, s })));
    assert.match(rawFence[2], /syn-string">\/\*&quot;<\/span>; .*syn-keyword">return/);
    const quoted = render("sample.rs", [
        { n: 1, s: 'let value = "first' },
        { n: 2, s: 'not \\" closed /*' },
        { n: 3, s: 'end"; return; // real' },
        { n: 4, s: "fn next() {}" },
    ]);
    assert.match(quoted[1], /syn-string">not .*closed \/\*<\/span>$/);
    assert.match(quoted[2], /syn-keyword">return.*syn-comment">\/\/ real/);
    assert.match(quoted[3], /syn-keyword">fn/);
    const nested = render("README.md", ["```rust", "/* outer /* inner", "*/ fn hidden() {}", "*/ fn visible() {}", "```"]
        .map((s, i) => ({ n: i + 1, s })));
    assert.match(nested[2], /syn-comment">\*\/ fn hidden/);
    assert.match(nested[3], /syn-comment">\*\/<\/span> .*syn-keyword">fn/);
    const go = render("main.go", [
        { n: 1, s: "const patterns = `assets/*" },
        { o: 1, s: "func old() {}" },
        { n: 2, s: "images/*\\`; var x = 1" },
        { n: 3, s: "func main() {}" },
        { n: 4, s: "const more = `" },
        { n: 20, s: "func end() {}" },
    ]);
    assert.doesNotMatch(go.join(""), /syn-comment/);
    assert.match(go[2], /syn-string">images.*syn-keyword">var/);
    for (const i of [1, 3, 5]) assert.match(go[i], /syn-keyword">func/);
    const fence = render("README.md", ["```go", "var x = `", "/*` // ok", "```"].map((s, i) => ({ n: i + 1, s })));
    assert.match(fence[2], /syn-string">\/\*`<\/span> <span class="syn-comment">\/\/ ok/);
    for (const quote of ['"""', "'''"]) {
        const python = render("sample.py", [
            { n: 1, s: `doc = ${quote}start` },
            { n: 2, s: `\\${quote} if True` },
            { n: 3, s: "# not a comment <&>" },
            { n: 4, s: `end\\\\${quote}; pass # done` },
            { n: 5, s: quote },
            { n: 10, s: "return True" },
        ]);
        assert.equal(python[2], '<span class="syn-string"># not a comment &lt;&amp;&gt;</span>');
        assert.doesNotMatch(python[1], /syn-keyword/);
        assert.match(python[3], /syn-string">end.*syn-keyword">pass.*syn-comment"># done/);
        assert.match(python[5], /syn-keyword">return/);
    }
});

test("multiline syntax state stays separate for old and new sides and resets over missing context", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        var syntaxFile = { path: "a.cs", hunks: [
            { rows: [
                { t: "del", o: 1, n: null, s: "/* old comment" },
                { t: "add", o: null, n: 1, s: "public int Value = 42;" },
                { t: "del", o: 2, n: null, s: "continued */" },
                { t: "add", o: null, n: 2, s: "/* new comment" },
                { t: "ctx", o: 3, n: 3, s: "continued */ public bool Done;" },
            ] },
            { rows: [{ t: "ctx", o: 20, n: 20, s: "public string Name;" }] },
        ] };
        var syntaxRows = highlightFile(syntaxFile);
    `, context);
    const rows = JSON.parse(vm.runInContext("JSON.stringify(syntaxRows)", context));
    assert.match(rows[0][0], /syn-comment/);
    assert.match(rows[0][1], /syn-keyword">public/);
    assert.doesNotMatch(rows[0][1], /syn-comment/);
    assert.match(rows[0][2], /syn-comment">continued \*\//);
    assert.match(rows[0][4], /syn-comment">continued \*\/<\/span> <span class="syn-keyword">public/);
    assert.match(rows[1][0], /syn-keyword">public/);
    assert.equal(vm.runInContext("highlightFile(syntaxFile) === syntaxRows", context), true);
    vm.runInContext('var lex = {}; highlightLine("<!-- start", "xml", lex)', context);
    assert.match(vm.runInContext('highlightLine("end --> <Node />", "xml", lex)', context), /syn-comment">end --&gt;<\/span> <span class="syn-keyword">&lt;Node/);
});

test("markdown highlighting keeps every marker visible and styles inline content", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext("var mdState = {}", context);
    const highlight = (text: string) => vm.runInContext(`highlightLine(${JSON.stringify(text)}, "markdown", mdState)`, context);
    const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    const escape = (text: string) => text.replace(/[&<>"']/g, (c: string) => required(entities[c]));
    const heading = highlight("## Setup `npm` **now** ##");
    assert.match(heading, /^<span class="md-mark">##<\/span><span class="md-heading"> Setup <span class="md-code"><span class="md-mark">`<\/span>npm<span class="md-mark">`<\/span><\/span>/);
    assert.match(heading, /md-strong"><span class="md-mark">\*\*<\/span>now<span class="md-mark">\*\*<\/span>/);
    assert.match(heading, /<span class="md-mark"> ##<\/span>$/);
    assert.doesNotMatch(highlight("#hashtag"), /md-heading/);
    const inline = highlight("Use **bold**, *it*, _em_ and ~~old~~ with `a`` b`.");
    assert.match(inline, /md-strong"><span class="md-mark">\*\*<\/span>bold/);
    assert.match(inline, /md-em"><span class="md-mark">\*<\/span>it/);
    assert.match(inline, /md-em"><span class="md-mark">_<\/span>em/);
    assert.match(inline, /md-del"><span class="md-mark">~~<\/span>old/);
    assert.match(inline, /md-code"><span class="md-mark">`<\/span>a`` b<span class="md-mark">`/);
    for (const plain of ["snake_case_name and 2 * 3 * 4", "\\*literal\\* and \\[x](y)", "a | b"]) assert.equal(highlight(plain), escape(plain));
    const links = highlight('[docs](https://x.y/a_(b) "T"), ![logo](p.png), [text][id], <https://a.b> and https://c.d/e.');
    assert.match(links, /md-mark">\[<\/span><span class="md-link">docs<\/span><span class="md-mark">\]\(<\/span><span class="md-url">https:\/\/x\.y\/a_\(b\)<\/span>/);
    assert.match(links, /md-mark">!\[<\/span><span class="md-link">logo/);
    assert.match(links, /md-link">text<\/span><span class="md-mark">\]\[<\/span><span class="md-url">id/);
    assert.match(links, /md-mark">&lt;<\/span><span class="md-url">https:\/\/a\.b<\/span>/);
    assert.match(links, /md-url">https:\/\/c\.d\/e<\/span>\.$/);
    assert.match(highlight("- [x] done"), /^<span class="md-list">-<\/span> <span class="md-mark">\[x\]<\/span> done$/);
    assert.match(highlight("12) item"), /^<span class="md-list">12\)<\/span>/);
    assert.match(highlight("> **bold** quote"), /^<span class="md-mark">&gt; <\/span><span class="md-quote"><span class="md-strong">/);
    assert.equal(highlight("| a | `b|c` |").match(/md-mark">\|/g).length, 3);
    assert.equal(highlight("|---|:--:|"), '<span class="md-mark">|---|:--:|</span>');
    assert.match(highlight('[id]: https://example.com "Title"'), /md-link">\[id\]:<\/span> <span class="md-url">https:\/\/example\.com/);
    assert.equal(highlight("***"), '<span class="md-mark">***</span>');
    const html = highlight("<script>alert(1)</script>");
    assert.match(html, /md-html">&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(highlight("text <!-- start"), /syn-comment">&lt;!-- start/);
    assert.match(highlight("end --> **after**"), /^<span class="syn-comment">end --&gt;<\/span> <span class="md-strong">/);
    for (const source of [
        "## Setup `npm` **now** ##", "**a *b* c** and __init__", '[x](https://y "z") <b>&</b>', "> - [ ] `q` ~~r~~",
        "| a | `b|c` |", "`unclosed **text", "**unclosed and ![alt", "<!-- note --> 'quoted'",
    ]) {
        assert.equal(vm.runInContext(`highlightLine(${JSON.stringify(source)}, "markdown")`, context).replace(/<\/?span\b[^>]*>/g, ""), escape(source));
    }
});

test("markdown fenced blocks highlight known languages, tint their rows, and reset over missing context", async () => {
    const context = vm.createContext({
        URLSearchParams, location: { search: "" },
        document: { addEventListener() {}, querySelector: () => ({}) },
        localStorage: { getItem: () => null }, setInterval() {},
    });
    await loadApp(context);
    vm.runInContext(`
        var mdFile = { path: "docs/README.md", hunks: [
            { rows: [
                { t: "ctx", o: 1, n: 1, s: "\`\`\`javascript" },
                { t: "add", o: null, n: 2, s: "const x = 1; // **not bold**" },
                { t: "ctx", o: 2, n: 3, s: "\`\`\`" },
                { t: "ctx", o: 3, n: 4, s: "**after**" },
                { t: "add", o: null, n: 5, s: "~~~text" },
                { t: "add", o: null, n: 6, s: "**plain**" },
            ] },
            { rows: [{ t: "ctx", o: 20, n: 21, s: "**bold**" }] },
        ] };
        var mdRows = highlightFile(mdFile);
    `, context);
    const rows = JSON.parse(vm.runInContext("JSON.stringify(mdRows)", context));
    assert.equal(rows[0][0], '<span class="md-block"><span class="md-mark">```</span><span class="md-lang">javascript</span></span>');
    assert.match(rows[0][1], /^<span class="md-block"><span class="syn-keyword">const<\/span>/);
    assert.match(rows[0][1], /syn-comment">\/\/ \*\*not bold\*\*/);
    assert.equal(rows[0][2], '<span class="md-block"><span class="md-mark">```</span></span>');
    assert.match(rows[0][3], /^<span class="md-strong">/);
    assert.match(rows[0][4], /md-lang">text/);
    assert.equal(rows[0][5], '<span class="md-block">**plain**</span>');
    assert.match(rows[1][0], /^<span class="md-strong">/);
});

test("syntax and line-number colors retain WCAG AA contrast on light and dark diff backgrounds", async () => {
    const css = await readFile(new URL("../dist/web/styles.css", import.meta.url), "utf8");
    assert.match(css, /td\.code\s*\{[^}]*color:\s*var\(--mr-code-fg\)/, "plain source must not inherit green/red statistics colors");
    assert.match(css, /body\[data-theme-tone="light"\]\s*\{/);
    assert.match(css, /:root:not\(\[data-theme-tone="light"\]\)\s*\{/);
    assert.match(css, /:root\[data-theme-tone="dark"\],\s*body\[data-theme-tone="dark"\]\s*\{/);
    const luminance = (hex: string) => {
        const rgb = required(hex.match(/[\da-f]{2}/gi)).map((part: string) => {
            const value = parseInt(part, 16) / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const themes = css.split("@media (prefers-color-scheme: dark)");
    const overlays = [...css.matchAll(/--mr-md-[\w-]+-bg:\s*rgba\(127,\s*127,\s*127,\s*([\d.]+)\);/g)].map((m) => Number(m[1]));
    assert.equal(overlays.length, 2, "markdown code and fence tints must stay neutral overlays");
    const blend = (hex: string, alpha: number) => `#${required(hex.match(/[\da-f]{2}/gi)).map((part: string) => Math.round(parseInt(part, 16) * (1 - alpha) + 127 * alpha).toString(16).padStart(2, "0")).join("")}`;
    for (const [index, section] of themes.entries()) {
        const colors = Object.fromEntries([...section.matchAll(/--mr-([\w-]+):\s*(#[\da-f]{6});/gi)].map((m) => [m[1], m[2]]));
        // Markdown tints only appear inside code cells, never over the line-number gutters.
        const backgrounds = [index ? "#0d1117" : "#ffffff", colors["add-bg"], colors["del-bg"], colors["sel-bg"]]
            .flatMap((bg) => [bg, ...overlays.map((alpha) => blend(bg, alpha))])
            .concat(colors["add-gutter"], colors["del-gutter"]);
        const foregrounds = Object.entries(colors).filter(([name]) => name.startsWith("syn-") || name === "code-fg" || name === "code-muted");
        for (const [name, color] of foregrounds) {
            for (const bg of backgrounds) {
                const values = [luminance(color), luminance(bg)].sort((a, b) => b - a);
                assert.ok((values[0] + 0.05) / (values[1] + 0.05) >= 4.5, `${index ? "dark" : "light"} ${name} on ${bg}`);
            }
        }
    }
});

test("agent run view distinguishes fix reports, resolution, rating source and discovery", () => {
    const state: AgentRunState = { runId: "", filter: "all", model: "", selected: "" };
    const evidence = { source: "source", baseline: "base", validation: "checks" };
    const finding = (id: string, severity: string, models: string[]) => threadFixture({
        threadId: id, status: "resolved", messages: [messageFixture({ body: "A short problem. Followed by its full rationale." })],
        anchor: { revisionId: "r1", path: "src/review.ts", startLine: 7, selectedLines: ["if (stopping) return;"] },
        agentReview: { runId: "run", revisionId: "r1", model: models[0]!, severity, category: "bug", assessment: "confirmed", evidence,
            contributions: models.map((model) => ({ model, body: "", evidence })), triage: { decision: "fix", reason: "Useful" } },
    });
    const shared = finding("shared", "required", ["a", "b"]);
    const resolved = finding("resolved", "critical", ["b"]);
    const reported = finding("reported", "optional", ["a"]);
    reported.messages.push(messageFixture({ outcome: "changed", author: "agent", body: "Changed the guard.", verification: "Regression check passed." }));
    reported.agentReview!.usefulness = "not-useful";
    const vote = (model: string, decision: "agree" | "disagree") => ({ model, decision, discussion: "", rationale: "" });
    resolved.agentReview!.votes = [vote("a", "agree"), vote("b", "agree"), vote("c", "agree")];
    resolved.agentReview!.criticality = "low";
    shared.agentReview!.votes = [vote("a", "agree"), vote("b", "agree"), vote("c", "disagree")];
    reported.agentReview!.assessment = "unverified";
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", revisionId: "r1",
        createdAt: "2026-01-01T00:00:00Z", models: ["a", "b"], focus: "both", intent: "", results: [] };
    const review = reviewFixture({ agentReviews: [run], threads: [shared, resolved, reported] });
    const before = JSON.stringify(review);
    const v = required(runDetail(review, state));
    assert.deepEqual([v.reported, v.resolved, v.reportWithChecks], [1, 3, 1], "closing a discussion does not manufacture a fix report");
    assert.deepEqual([v.useful, v.rated, v.humanRated], [2, 3, 1], "the human vote overrides the agent");
    assert.deepEqual(v.models.map((m) => [m.model, m.sole, m.shared]), [["a", 1, 1], ["b", 1, 1]], "votes and duplicate origins do not create extra discoveries");
    assert.deepEqual(v.findings.map((f) => f.id), ["resolved", "shared", "reported"], "severity ordering uses the stored final severity");
    assert.equal(v.findings[0]?.location, "src/review.ts:7");
    assert.equal(v.findings[0]?.code, "if (stopping) return;");
    assert.equal(v.findings[0]?.title, "A short problem.");
    assert.equal(v.selectedRun.cost.amount, null);
    assert.equal(v.models[0]?.proposals, null, "missing legacy proposals are not zero");
    assert.deepEqual(v.models.map((m) => [m.model, m.useful, m.notUseful, m.unrated]), [["a", 1, 1, 0], ["b", 2, 0, 0]], "per-model usefulness uses the same effective ratings as the run");
    assert.deepEqual(v.severityGroups.map((g) => [g.severity, g.entries.length]), [["critical", 1], ["required", 1], ["optional", 1]]);
    assert.deepEqual(v.findings.map((f) => f.confidence), ["high", "medium", "low"], "confidence is derived from consensus votes and the recorded assessment");
    assert.deepEqual(v.findings.map((f) => f.criticality), ["low", null, null], "criticality is not inferred from confidence or priority");
    const mild = finding("mild", "required", ["a"]);
    mild.agentReview!.criticality = "medium";
    const severe = finding("severe", "required", ["b"]);
    severe.agentReview!.criticality = "critical";
    const byCriticality = required(runDetail(reviewFixture({ agentReviews: [run], threads: [finding("unrated", "required", ["a"]), mild, severe] }), state));
    assert.deepEqual(byCriticality.findings.map((f) => f.id), ["severe", "mild", "unrated"], "criticality orders findings within a merge priority");
    assert.deepEqual([v.models[0]?.ms, v.models[0]?.credits, v.coordination.length], [null, null, 0], "unrecorded time and billing stay unknown");
    assert.equal(required(runDetail(review, { ...state, model: "a" })).filtered.length, 2);
    assert.equal(required(runDetail(review, { ...state, filter: "open" })).filtered.length, 0);
    assert.equal(required(runDetail(review, { ...state, filter: "reported" })).filtered[0]?.id, "reported");
    assert.equal(v.selected, null, "no finding is expanded until the user picks one");
    assert.equal(required(runDetail(review, { ...state, selected: "shared" })).selected?.id, "shared");
    assert.equal(required(runDetail(review, { ...state, model: "b", selected: "reported" })).selected, null, "a filtered-out finding is not shown expanded");
    assert.equal(JSON.stringify(review), before, "the view derives values without changing the stored review");
    run.state = "failed";
    assert.equal(required(runDetail(review, state)).complete, false, "an incomplete run is not reported as complete");
    const pending: AgentReviewRun = { ...run, runId: "pending", state: "running",
        results: [{ model: "a", digest: "", state: "completed", threadIds: [], finishedAt: "", candidates: [finding("candidate", "required", ["a"])] }] };
    const undecided = required(runDetail(reviewFixture({ agentReviews: [pending] }), state));
    assert.deepEqual([undecided.decided, undecided.models[0]?.proposals, undecided.models[0]?.rejected], [false, 1, null],
        "before consensus, proposals are not counted as rejected");
    assert.equal(v.decided, true, "published findings mean consensus decided, even without a consensus record");
    assert.equal(runDetail(reviewFixture(), state), null);
});

test("completed run separates shared proposals from vote-only findings and missing records from zero", () => {
    const state: AgentRunState = { runId: "", filter: "all", model: "", selected: "" };
    const models = ["a", "b", "voter"];
    const evidence = { source: "source", baseline: "base", validation: "checks" };
    const votes = models.map((model) => ({ model, decision: "agree" as const, rationale: "checked", discussion: "" }));
    const threads = [["a", "b"], ["a"], ["b"]].map((authors, index) => threadFixture({
        threadId: `finding-${index}`,
        agentReview: { runId: "run", model: authors[0]!, revisionId: "r1", assessment: "confirmed", severity: "required",
            category: "bug", evidence, votes, contributions: authors.map((model) => ({ model, evidence, body: "problem" })) },
    }));
    const start = "2026-01-01T00:00:00Z";
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", createdAt: start, finishedAt: "2026-01-01T00:00:30Z",
        models, focus: "both", intent: "", revisionId: "r1", protocol: "consensus-v1",
        results: models.map((model) => {
            const own = threads.filter((f) => f.agentReview!.contributions!.some((c) => c.model === model));
            return { model, state: "completed", digest: "", threadIds: own.map((f) => f.threadId), candidates: own, finishedAt: start };
        }),
        consensus: [
            { kind: "finding", sources: [{ model: "a", index: 0 }, { model: "b", index: 0 }], votes },
            { kind: "finding", sources: [{ model: "a", index: 1 }], votes },
            { kind: "finding", sources: [{ model: "b", index: 1 }], votes },
            { kind: "ponytail", sources: [{ model: "voter", index: 0 }], votes },
        ],
        ponytailThreadId: "opportunity",
    };
    const view = required(runDetail(reviewFixture({ agentReviews: [run], threads: [...threads, threadFixture({ threadId: "opportunity" })] }), state));
    assert.deepEqual(view.models.map((m) => [m.proposals, m.published, m.voteOnly?.map((f) => f.id)]), [
        [2, 2, ["finding-2"]], [2, 2, ["finding-1"]], [0, 0, ["finding-0", "finding-1", "finding-2"]],
    ]);
    assert.deepEqual([view.findings.length, view.opportunityCount], [3, 1]);
    assert.deepEqual([view.selectedRun.durationMs, view.models[2]?.reportMs, view.models[2]?.ms], [30_000, 0, null]);
    const legacy = { ...run, results: [], consensus: undefined, finishedAt: undefined };
    for (const f of threads) {
        delete f.agentReview!.votes;
        delete f.agentReview!.contributions;
    }
    const old = required(runDetail(reviewFixture({ agentReviews: [legacy], threads }), state));
    const voter = old.models[2]!;
    assert.deepEqual([voter.proposals, voter.published, voter.voteOnly, voter.reportMs, voter.credits, old.selectedRun.durationMs],
        [null, null, null, null, null, null]);
    const direct: AgentReviewRun = { ...legacy, protocol: undefined, results: run.results.map((r) => ({ ...r, candidates: undefined })) };
    const proposed = (r: AgentReviewRun) => required(runDetail(reviewFixture({ agentReviews: [r], threads }), state)).models.map((m) => m.proposals);
    assert.deepEqual(proposed(direct), [2, 2, 0], "legacy reports published each proposal directly");
    assert.deepEqual(proposed({ ...direct, results: [{ ...direct.results[0]!, state: "failed" }] }), [null, null, null]);
    assert.deepEqual(proposed({ ...direct, protocol: "consensus-v1" }), [null, null, null], "published IDs do not count rejected candidates");
    const solo = { ...direct, results: [{ ...direct.results[0]!, threadIds: [threads[0]!.threadId] }, direct.results[2]!] };
    const ballotless = required(runDetail(reviewFixture({ agentReviews: [solo], threads: [threads[0]!] }), state));
    assert.deepEqual(ballotless.models[0]?.voteOnly, [], "the only author cannot have vote-only findings");
    assert.equal(ballotless.models[2]?.voteOnly, null, "another author's finding requires this reviewer's ballot");
    const failed: AgentReviewRun = { ...run, state: "failed", transport: "sessions",
        sessions: { reviewers: { a: "session-a" } }, sessionUsage: { "session-a": { role: "reviewer", status: "unavailable", requestMs: [1200] } },
        consensus: undefined, results: [{ ...run.results[0]!, state: "failed", finishedAt: "2026-01-01T00:00:20Z" }] };
    const failure = required(runDetail(reviewFixture({ agentReviews: [failed] }), state));
    assert.deepEqual([failure.models[0]?.reportMs, failure.models[0]?.ms, failure.selectedRun.durationMs], [null, 1200, 30_000]);
});

test("discussion totals retain closed and stale threads without treating replies or reports as new discussions", () => {
    const run: AgentReviewRun = { runId: "current", owner: "owner", claimPid: 0, state: "completed", revisionId: "r2",
        createdAt: "", models: ["a"], focus: "review", intent: "", results: [] };
    const location = { path: "src/a.ts", revisionId: "r2", state: "current" as const };
    const finding = (threadId: string) => threadFixture({
        threadId, location,
        agentReview: { runId: "current", revisionId: "r2", model: "a", severity: "required", category: "bug", assessment: "confirmed",
            evidence: { source: "source", baseline: "base", validation: "checks" } },
    });
    const open = finding("open");
    const fixed = finding("fixed");
    fixed.messages.push(messageFixture({ author: "agent", outcome: "changed", verification: "Regression passed." }));
    const stale = finding("stale");
    stale.location = { ...location, state: "outdated" };
    const older = finding("older");
    older.agentReview!.runId = "older";
    older.location = null;
    older.anchor = { path: "src/b.ts", revisionId: "r1" };
    const threads = [open, fixed, stale, older,
        threadFixture({ threadId: "resolved", status: "resolved", location }),
        threadFixture({ threadId: "closed", status: "closed", location }),
        threadFixture({ threadId: "renamed", status: "wontfix", anchor: { ...location, path: "src/old.ts" }, location }),
        threadFixture({ threadId: "question", kind: "overview", messages: [messageFixture({ author: "agent", outcome: "needs-input" })] }),
        threadFixture({ threadId: "report", kind: "overview" }),
        threadFixture({ threadId: "orphan-report", kind: "overview", ponytailReport: { runId: "gone", revisionId: "r0" } }),
    ];
    const review = reviewFixture({ currentRevisionId: "r2", agentReviews: [{ ...run, runId: "older" }, run], threads });
    const counts = () => sidebarCounts(threads, agentReviewsView(review, () => false).outstanding, new Set(["report"]),
        thread => thread.location?.state === "current");
    const before = JSON.stringify(review);
    const result = counts();
    assert.deepEqual(result.files.get("src/a.ts"), { total: 6, toAddress: 1 });
    assert.deepEqual(result.files.get("src/b.ts"), { total: 1, toAddress: 0 }, "an unavailable current location retains its original path's history");
    assert.equal(result.files.has("src/old.ts"), false, "renamed threads count at their current location, not twice");
    assert.deepEqual(result.overview, { total: 3, toAddress: 1 }, "Overview counts the question and two unplaced threads, not reports");
    assert.deepEqual(sumDiscussionCounts(result.files.values()), { total: 7, toAddress: 1 });
    assert.equal(JSON.stringify(review), before, "viewing counts does not change thread status or stored data");
    open.messages.push(messageFixture({ author: "agent", outcome: "answered" }), messageFixture({ author: "agent", outcome: "changed", verification: "Regression passed." }));
    const after = counts();
    assert.deepEqual(after.files.get("src/a.ts"), { total: 6, toAddress: 0 }, "fixing removes work, not the discussion");
    assert.deepEqual(sumDiscussionCounts(after.files.values()), { total: 7, toAddress: 0 }, "replies do not increase folder totals");
});

test("finding work counts exclude addressed findings while their discussions and evidence remain visible", () => {
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", revisionId: "r1",
        createdAt: "", models: ["a"], focus: "review", intent: "", results: [] };
    const threads = ["changed", "already-fixed", "no-longer-applies", "blocked"].map((outcome, index) => threadFixture({
        threadId: `finding-${index}`,
        messages: [messageFixture({ author: "agent", body: "Finding" }),
            messageFixture({ author: "agent", outcome, body: "Checked current code.", verification: "Compared affected caller." })],
        agentReview: { runId: "run", revisionId: "r1", model: "a", severity: "required", category: "bug", assessment: "confirmed",
            approvalMessageId: `approval-${index}`, evidence: { source: "source", baseline: "base", validation: "checks" } },
    }));
    const review = reviewFixture({ agentReviews: [run], threads, currentRevisionId: "r2" });
    const page = agentRunView(review, { runId: "run", filter: "all", model: "", selected: "" }, () => false);
    const detail = required(page.detail);
    assert.equal(page.reviews.outstanding.size, 1, "open discussion is not outstanding implementation work");
    assert.equal(detail.selectedRun.countLabel, "1/4 discussions");
    assert.equal(detail.status.label, "Needs attention");
    assert.equal(detail.open, 1);
    assert.equal(detail.reported, 3);
    assert.deepEqual(detail.findings.filter(f => !f.open).map(f => f.disposition).sort(),
        ["Already fixed", "Fixed", "No longer applies"].sort());
    assert.deepEqual(detail.findings.filter(f => !f.open).map(f => f.approval.state), ["addressed", "addressed", "addressed"]);
    assert.equal(threads.every(thread => thread.status === "active"), true, "viewing results never resolves a discussion");
    const pending = required(runDetail(review, { runId: "run", filter: "open", model: "", selected: "" }));
    assert.deepEqual(pending.filtered.map(f => f.id), ["finding-3"]);
    threads[1].messages.push(messageFixture({ author: "agent", outcome: "answered", body: "Explained the evidence." }));
    assert.equal(agentReviewsView(review, () => false).outstanding.size, 1, "a discussion reply does not erase the recheck outcome");
    threads[1].messages.push(messageFixture({ author: "agent", outcome: "blocked", body: "A new caller still requires a decision." }));
    assert.equal(agentReviewsView(review, () => false).outstanding.size, 2, "a later unresolved outcome restores outstanding work");
    delete threads[2].messages[1].verification;
    assert.equal(agentReviewsView(review, () => false).outstanding.size, 3, "a recheck outcome without evidence cannot hide a finding");
    delete threads[0].messages[1].verification;
    assert.equal(agentReviewsView(review, () => false).outstanding.size, 4, "a changed report without verification is not completed work");
});

test("a completed run follows fix delivery through queued, in progress, blocked and verified completion", () => {
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", revisionId: "r1",
        createdAt: "", models: ["a"], focus: "review", intent: "", results: [] };
    const thread = threadFixture({
        messages: [messageFixture({ author: "agent", body: "Finding" })],
        agentReview: { runId: "run", revisionId: "r1", model: "a", severity: "required", category: "bug", assessment: "confirmed",
            evidence: { source: "source", baseline: "base", validation: "checks" } },
    });
    const review = reviewFixture({ agentReviews: [run], threads: [thread], currentRevisionId: "r2" });
    const expect = (state: string, label: string) => {
        const before = JSON.stringify(review);
        const view = required(runDetail(review, { runId: "run", filter: "reported", model: "hidden", selected: "" }));
        assert.deepEqual(view.status, { state, label });
        assert.equal(view.runs[0]?.label, `r1 · ${label} · ${view.selectedRun.countLabel}`);
        assert.equal(view.filtered.length, 0, "filters must not hide ongoing work from the run status");
        assert.equal(view.complete, true, "review and consensus remain completed while findings are addressed");
        assert.equal(view.active, false, "fix work does not make the reviewer transport active again");
        assert.equal(JSON.stringify(review), before, "display status does not rewrite stored run or finding state");
    };
    expect("needs-attention", "Needs attention");
    for (const state of ["requested", "discussing"] as const) {
        run.triage = { state };
        expect("triaging", "Deciding fixes");
    }
    run.triage = { state: "failed", error: "No triage reply" };
    expect("needs-attention", "Needs attention");
    run.triage = { state: "completed" };
    const approval = messageFixture({ messageId: "approval", author: "user", reviewIntent: "approve", delivery: { state: "queued" } });
    thread.agentReview!.approvalMessageId = approval.messageId;
    thread.messages.push(approval);
    for (const state of ["saving", "queued"] as const) {
        approval.delivery!.state = state;
        expect("fixes-queued", "Fixes queued");
    }
    approval.delivery!.state = "processing";
    for (const parallelPhase of ["analyzing", "ready", "applying"] as const) {
        approval.delivery!.parallelPhase = parallelPhase;
        expect("fixing", "Fixes in progress");
    }
    for (const state of ["failed", "no-reply", "replied"] as const) {
        approval.delivery!.state = state;
        expect("needs-attention", "Needs attention");
    }
    thread.messages.push(messageFixture({ author: "agent", outcome: "blocked", body: "Needs host support." }));
    expect("needs-attention", "Needs attention");
    const retry = messageFixture({ messageId: "retry", author: "user", delivery: { state: "processing" } });
    thread.messages.push(retry);
    expect("fixing", "Fixes in progress");
    thread.messages.push(messageFixture({ author: "agent", outcome: "changed", verification: "Regression passed." }));
    expect("fixing", "Fixes in progress");
    retry.delivery!.state = "replied";
    expect("completed", "Completed");
});

test("reopening a finding retires its old outcome without erasing history or hiding a pending follow-up", () => {
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", revisionId: "r1",
        createdAt: "", models: ["a"], focus: "review", intent: "", results: [] };
    const oldFix = messageFixture({ messageId: "old-fix", author: "agent", outcome: "changed", verification: "Original regression passed." });
    const thread = threadFixture({ status: "resolved", messages: [oldFix],
        agentReview: { runId: "run", revisionId: "r1", model: "a", severity: "required", category: "bug", assessment: "confirmed",
            evidence: { source: "source", baseline: "base", validation: "checks" } } });
    const review = reviewFixture({ agentReviews: [run], threads: [thread] });
    const finding = () => required(required(runDetail(review, { runId: "run", filter: "all", model: "", selected: "" })).findings[0]);
    assert.equal(finding().disposition, "Fixed");
    thread.status = "active";
    required(thread.agentReview).reopenedAfterMessageId = oldFix.messageId;
    assert.equal(finding().disposition, "Open");
    assert.equal(finding().approval.state, "ready", "the old fixed outcome does not mask a reopened finding");
    const pending = messageFixture({ messageId: "follow-up", delivery: { state: "queued" } });
    thread.messages.push(pending, messageFixture({ messageId: "new-fix", author: "agent", outcome: "changed", verification: "New regression passed." }));
    assert.equal(finding().disposition, "Open", "a late fix report cannot hide an unanswered follow-up");
    required(pending.delivery).state = "replied";
    thread.status = "resolved";
    assert.equal(finding().disposition, "Fixed");
    assert.equal(thread.messages[0], oldFix, "the previous completion remains inspectable");
});

test("agent run view owns Decisions state, labels and counts independently of finding filters", () => {
    const run: AgentReviewRun = { runId: "run", owner: "owner", claimPid: 0, state: "completed", revisionId: "r1",
        createdAt: "", models: ["a"], focus: "review", intent: "", results: [], transport: "sessions" };
    const findings = (["fix", "skip", "ask", undefined] as const).map((decision, index) => threadFixture({
        threadId: `finding-${index}`,
        agentReview: { runId: "run", revisionId: "r1", model: "a", severity: "required", category: "bug", assessment: "confirmed",
            evidence: { source: "source", baseline: "base", validation: "checks" },
            ...(decision ? { triage: { decision, reason: "Recorded decision" } } : {}) },
    }));
    const review = reviewFixture({ agentReviews: [run], threads: findings });
    const read = () => required(runDetail(review, { runId: "run", filter: "reported", model: "missing", selected: "" })).decisions;
    assert.equal(read(), null);
    run.triage = { state: "requested" };
    assert.deepEqual(read(), { kind: "pending", message: "The consensus sub-session is deciding what to fix." });
    run.transport = "background";
    run.triage = { state: "discussing" };
    assert.deepEqual(read(), { kind: "pending", message: "The child session is deciding what to fix." });
    run.triage = { state: "failed", error: "<boom>" };
    assert.deepEqual(read(), { kind: "failed", message: "The child session could not decide what to fix: <boom>" },
        "view-model text stays unescaped for the renderer");
    delete run.triage.error;
    assert.deepEqual(read(), { kind: "failed", message: "The child session could not decide what to fix." });
    run.transport = "sessions";
    run.triage = { state: "completed" };
    assert.deepEqual(read(), {
        kind: "completed",
        message: "Decisions: 1 to fix · 1 skipped · 1 needs your input · 1 undecided",
        title: "The consensus sub-session decided whether to fix, skip, or ask you about each published finding. Your usefulness votes are recorded separately.",
    });
    required(findings[3].agentReview).triage = { decision: "ask", reason: "Needs a decision" };
    assert.equal(read()?.message, "Decisions: 1 to fix · 1 skipped · 2 need your input");
    review.threads = [];
    assert.equal(read()?.message, "Decisions: 0 to fix · 0 skipped · 0 need your input");
});

test("dense reduction uses net savings against pinned additions, not votes or duplicate proposals", () => {
    const models = ["a", "b"];
    const votes: ConsensusVote[] = models.map((model) => ({ model, decision: "agree", rationale: "", discussion: "" }));
    const run: AgentReviewRun = { runId: "run", revisionId: "r1", owner: "owner", state: "completed", createdAt: "", claimPid: 1,
        models, focus: "both", intent: "", consensus: [{ kind: "ponytail", sources: models.map((model) => ({ model, index: 0 })), votes }],
        results: models.map((model, i) => ({ model, digest: "", state: "completed", threadIds: [], finishedAt: "", ponytail: {
            status: "used", summary: "", benefits: [{ proposal: "Reuse helper", benefit: "Less duplication", evidence: { source: "", baseline: "", validation: "" },
                lineEstimate: { ranges: [{ path: "f.ts", startLine: 10, endLine: 25 }], replacementLines: i ? 4 : 2 } }],
        } })) };
    const review = reviewFixture({ agentReviews: [run], revisions: [{ revisionId: "r1", fingerprint: "", createdAt: "", headCommit: "", baseCommit: "", files: 1, additions: 60, deletions: 100 }] });
    const read = () => required(runDetail(review, { runId: "run", filter: "all", model: "", selected: "" })).reduction;
    assert.equal(read().label, "Estimated 20% fewer added lines", "use the more conservative estimate once");
    run.consensus!.push({ kind: "ponytail", sources: [{ model: "b", index: 1 }], votes: votes.map((v) => ({ ...v, decision: "uncertain" })) });
    const benefits = run.results[1]!.ponytail!.benefits;
    benefits.push({ ...benefits[0]! });
    assert.equal(read().label, "Estimated 20% fewer added lines", "rejected groups cannot affect savings");
    run.consensus![1]!.votes = votes;
    assert.match(read().detail, /overlapping/);
    delete benefits[1]!.lineEstimate;
    assert.equal(read().label, "Not estimated", "a missing estimate is not zero");
    review.revisions[0]!.additions = 0;
    assert.match(read().detail, /baseline/);
});

test("unified runs estimate only confirmed simplifications and only when simplification was reviewed", () => {
    const simplification = (threadId: string, lineEstimate?: { ranges: { path: string; startLine: number; endLine: number }[]; replacementLines: number }, assessment = "confirmed") => threadFixture({
        threadId, agentReview: { runId: "run", revisionId: "r1", model: "a", severity: "optional", category: "simplification", assessment,
            evidence: { source: "", baseline: "", validation: "" }, ...(lineEstimate ? { lineEstimate } : {}) },
    });
    const run: AgentReviewRun = { runId: "run", revisionId: "r1", owner: "owner", state: "completed", createdAt: "", claimPid: 1,
        models: ["a"], focus: "both", intent: "", unifiedSimplification: true, consensus: [], results: [] };
    const review = reviewFixture({ agentReviews: [run], threads: [
        simplification("s1", { ranges: [{ path: "f.ts", startLine: 1, endLine: 10 }], replacementLines: 4 }),
        simplification("s2", { ranges: [{ path: "f.ts", startLine: 20, endLine: 25 }], replacementLines: 0 }),
    ], revisions: [{ revisionId: "r1", fingerprint: "", createdAt: "", headCommit: "", baseCommit: "", files: 1, additions: 60, deletions: 0 }] });
    const read = () => required(runDetail(review, { runId: "run", filter: "all", model: "", selected: "" }));
    assert.equal(read().reduction.label, "Estimated 20% fewer added lines", "(10 - 4) + (6 - 0) of 60 added lines");
    assert.deepEqual(read().simplificationFindings.map((f) => f.estimate?.label).sort(), ["−6 lines", "−6 lines"]);
    assert.deepEqual([read().hasSimplification, read().opportunityCount, read().models[0]?.opportunities], [true, 2, 2]);
    for (const assessment of ["rejected", "pre-existing", "unverified"]) {
        review.threads.push(simplification(`${assessment}-estimated`,
            { ranges: [{ path: "f.ts", startLine: 30, endLine: 31 }], replacementLines: 0 }, assessment));
        assert.equal(read().reduction.label, "Estimated 20% fewer added lines", `${assessment} estimates cannot inflate savings`);
        review.threads.push(simplification(`${assessment}-missing`, undefined, assessment));
        assert.equal(read().reduction.label, "Estimated 20% fewer added lines", `${assessment} missing estimates cannot suppress confirmed savings`);
    }
    assert.equal(read().findings.length, 8, "non-confirmed findings remain in the review log");
    review.threads = review.threads.slice(2);
    assert.equal(read().reduction.label, "Not estimated", "no confirmed simplification is not an estimated zero");
    review.threads.push(simplification("zero", { ranges: [{ path: "f.ts", startLine: 1, endLine: 10 }], replacementLines: 10 }));
    assert.equal(read().reduction.label, "Estimated 0% fewer added lines", "a real confirmed zero-saving estimate remains available");
    review.threads.push(simplification("s3"));
    assert.equal(read().reduction.label, "Not estimated", "a missing estimate is not zero");
    assert.equal(read().findings.find((f) => f.id === "s3")?.estimate?.label, "Lines not estimated");
    run.focus = "review";
    assert.deepEqual([read().hasSimplification, read().simplificationFindings.length], [false, 0], "a review-only run did not assess simplification");
});

test("dense run labels runs without a start time and keeps unvoted simplifications as each reviewer's own records", () => {
    const benefit = { proposal: "Inline the helper", benefit: "One fewer indirection", evidence: { source: "s", baseline: "b", validation: "v" } };
    const run: AgentReviewRun = { runId: "legacy", revisionId: "r1", owner: "owner", state: "partial", createdAt: "", claimPid: 1,
        models: ["a"], focus: "both", intent: "",
        results: [{ model: "a", digest: "", state: "completed", threadIds: [], finishedAt: "", ponytail: { status: "used", summary: "", benefits: [benefit] } }] };
    const read = () => required(runDetail(reviewFixture({ agentReviews: [run] }), { runId: "", filter: "all", model: "", selected: "" }));
    assert.equal(read().runs[0]?.label, "r1 · Incomplete · 0/0 discussions", "a run recorded without a start time shows no date");
    assert.deepEqual(read().unvotedSimplifications, [{ model: "a", title: "Inline the helper", body: "One fewer indirection", location: "", evidence: benefit.evidence }]);
    run.consensus = [];
    assert.deepEqual(read().unvotedSimplifications, [], "once votes are recorded, proposals appear only as voted results");
});

test("agent reviews view groups findings under their runs with active/total discussion counts", async (t) => {
    const run = (runId: string, revisionId: string, state = "completed") => ({ runId, revisionId, state, focus: "review", models: ["m"], results: [] });
    const finding = (threadId: string, runId: string, status = "active") => ({
        threadId, kind: "overview", status, messages: [], agentReview: { runId, revisionId: "r1", severity: "required", assessment: "confirmed",
            evidence: { source: "source", baseline: "baseline", validation: "validation" } },
    });

    await t.test("run impact counts published comments while independent proposals and consensus retain their separate provenance", () => {
        const evidence = { source: "source", baseline: "baseline", validation: "validation" };
        const candidate = (threadId: string, model: string, body: string) => threadFixture({
            threadId, messages: [messageFixture({ body })],
            agentReview: { runId: "run", model, revisionId: "r1", category: "bug", assessment: "confirmed", severity: "required", evidence },
        });
        const a = candidate("a", "a", "A real bug. This second sentence explains the evidence.");
        const duplicate = candidate("duplicate", "b", "The same bug");
        const rejected = candidate("rejected", "a", "A suspected bug");
        const votes: ConsensusVote[] = ["a", "b"].map((model) => ({ model, decision: "agree", severity: "required", discussion: "Rechecked", rationale: "Verified" }));
        const finding = threadFixture({ ...a, status: "resolved", agentReview: {
            ...required(a.agentReview), votes, triage: { decision: "fix", reason: "Actionable" },
            contributions: [a, duplicate].map((c) => ({ model: required(c.agentReview).model, body: c.messages[0]!.body, evidence })),
        } });
        const run: AgentReviewRun = {
            runId: "run", revisionId: "r1", owner: "owner", state: "completed", createdAt: "2026-01-01T00:00:00Z",
            finishedAt: "2026-01-01T00:02:06Z", claimPid: 1, models: ["a", "b"], focus: "both", intent: "", transport: "sessions", protocol: "consensus-v1",
            sessions: { root: "root", consensus: "consensus", reviewers: { a: "sa", b: "sb" } },
            reviewerUsage: { a: { status: "complete", totalNanoAiu: 100 }, b: { status: "complete", totalNanoAiu: 200 } },
            sessionUsage: { root: { role: "root", status: "complete", totalNanoAiu: 30 }, consensus: { role: "consensus", status: "complete", totalNanoAiu: 40 } },
            ponytailThreadId: "overview",
            results: [
                { model: "a", digest: "", state: "completed", finishedAt: "", threadIds: ["a"], candidates: [a, rejected],
                    ponytail: { status: "used", summary: "", benefits: [{ proposal: "Simpler helper", benefit: "Less duplication", evidence }] } },
                { model: "b", digest: "", state: "completed", finishedAt: "", threadIds: ["a"], candidates: [duplicate],
                    ponytail: { status: "used", summary: "", benefits: [{ proposal: "Reuse the helper", benefit: "Less code", evidence }] } },
            ],
            consensus: [
                { kind: "finding", sources: [{ model: "a", index: 0 }, { model: "b", index: 0 }], votes },
                { kind: "finding", sources: [{ model: "a", index: 1 }], votes: [votes[0]!, { ...votes[1]!, decision: "uncertain" }] },
                { kind: "ponytail", sources: [{ model: "a", index: 0 }, { model: "b", index: 0 }], votes },
            ],
        };
        const get = (overrides: Partial<AgentReviewRun> = {}, threads = [finding]) => required(agentReviewsView(
            reviewFixture({ agentReviews: [{ ...run, ...overrides }], threads }), () => false).runs[0]);
        const view = get();
        assert.equal(view.countLabel, "0/1 discussion", "duplicates, rejected candidates, and the separate overview do not inflate the count");
        assert.equal(view.durationMs, 126_000);
        assert.equal(view.cost.label, "Total AI credits");
        assert.equal(view.cost.amount, 370);
        assert.deepEqual(view.unpublished.map((v) => [v.title, v.reporters, v.votes.map((vote) => vote.decision), v.threadId]),
            [["A suspected bug", ["a"], ["agree", "uncertain"], null]], "the published group is not repeated as unpublished");
        assert.deepEqual(view.simplifications.map((v) => [v.title, v.threadId]), [["Simpler helper", "overview"]]);
        assert.equal(view.ponytailOutcome, "1 agreed simplification", "two reviewers proposed the same published opportunity");
        const noOverview = { ponytailThreadId: undefined, consensus: [] };
        assert.equal(get(noOverview).ponytailOutcome, "No agreed simplifications");
        assert.equal(get({ ...noOverview, results: [] }).ponytailOutcome, null, "focus alone is not evidence that Ponytail ran");
        assert.equal(get({ ...noOverview, results: run.results.map((r) => ({ ...r, ponytail: { status: "unavailable", summary: "", benefits: [] } })) }).ponytailOutcome, "Unavailable");
        assert.equal(get({ ...noOverview, consensus: undefined, state: "running" }).ponytailOutcome, "Awaiting consensus");
        assert.equal(get({ protocol: undefined, consensus: undefined }).ponytailOutcome, "Overview published");
        assert.equal(get({ unifiedSimplification: true }).ponytailOutcome, null, "newer runs publish simplifications as findings");
        assert.equal(get({ state: "running" }).cost.label, "AI credits subtotal (partial)");
        assert.equal(get({ reviewerUsage: {} }).cost.amount, 70);
        assert.equal(get({ reviewerUsage: {} }).cost.label, "AI credits subtotal (partial)");
        assert.equal(get({ reviewerUsage: {}, sessionUsage: {} }).cost.amount, null);
        assert.equal(get({ finishedAt: "2025-01-01T00:00:00Z" }).durationMs, null);
        const legacy = get({ consensus: undefined, results: run.results.map((r) => ({ ...r, candidates: undefined })) });
        assert.deepEqual([legacy.unpublished, legacy.simplifications], [[], []], "a run without consensus has nothing unpublished");
    });
    const view = (threads: unknown[], agentReviews: unknown[], drafts: string[] = []) => agentReviewsView({
        reviewId: "r", currentRevisionId: "r2", threads: [...threads, { threadId: "manual", kind: "overview", status: "active", messages: [] }], agentReviews,
    } as unknown as Review, (threadId) => drafts.includes(threadId));

    const empty = view([], []);
    assert.deepEqual([empty.outstanding.size, empty.total, empty.runs.length, empty.orphans], [0, 0, 0, null]);

    const threads = [finding("a1", "old"), finding("a2", "old", "resolved"), finding("b1", "mid", "closed"), finding("x1", "gone", "wontfix")];
    const result = view(threads, [run("old", "r1"), run("mid", "r1"), run("new", "r2")]);
    assert.deepEqual([result.outstanding.size, result.total], [0, 4], "superseded findings remain in history, not in the work count");
    assert.deepEqual(result.runs.map((entry) => [entry.run.runId, entry.countLabel]), [["new", "0/0 discussions"], ["mid", "0/1 discussion"], ["old", "0/2 discussions"]], "newest first");
    assert.deepEqual(result.runs.map((entry) => entry.codeChanged), [false, true, true], "the code-change note does not replace a completed run's status");
    const old = result.runs[2]!;
    assert.deepEqual([old.open.map((t) => t.threadId), old.closed.map((t) => t.threadId), old.closedExpanded], [["a1"], ["a2"], false]);
    assert.deepEqual(result.orphans && [result.orphans.open.length, result.orphans.closed.map((t) => t.threadId)], [0, ["x1"]]);

    const drafted = view(threads, [run("mid", "r1"), run("new", "r2")], ["b1"]).runs[1]!;
    assert.deepEqual([drafted.run.runId, drafted.closedExpanded], ["mid", true], "an unposted reply keeps its closed fold open");

    const report = { threadId: "report", kind: "overview", status: "active", messages: [], ponytailReport: { runId: "old", revisionId: "r1" } };
    const reported = view([...threads, report, { ...report, threadId: "orphan-report", ponytailReport: { runId: "gone", revisionId: "r1" } }], [run("old", "r1")]);
    assert.deepEqual([reported.outstanding.size, reported.total, [...reported.reportThreadIds]], [1, 4, ["report"]],
        "standalone reports are not actionable findings; a report without a recorded run stays in the Overview");
    const withReport = reported.runs[0]!;
    assert.deepEqual([withReport.report?.threadId, withReport.openCount, withReport.countLabel], ["report", 1, "1/2 discussions"]);
});
