import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { parseUnifiedDiff, SUGGESTED_REVIEWERS } from "./modules.mjs";
import { loadApp as runApp, MockElement } from "./load-app.mjs";

// Loads the page script into a bare vm context. Elements are created on demand and remembered per selector,
// so a test can render one piece of the page and read its markup back.
interface MockNode {
    innerHTML: string;
    textContent: string;
    className: string;
    hidden: boolean;
    inert?: boolean;
    scrollTop: number;
    insertAdjacentHTML?: (position: InsertPosition, html: string) => void;
    focus: () => number | void;
    setSelectionRange?: (start: number, end: number) => void;
    selectionRange?: [number, number];
    tagName?: string;
    dataset?: Record<string, string>;
    closest?: (selector: string) => MockNode | null;
    querySelector?: (selector: string) => unknown;
    querySelectorAll?: (selector: string) => MockNode[];
    contains?: (node: MockNode | null) => boolean;
    classList?: { toggle: (name: string, force?: boolean) => boolean };
}

interface DialogState {
    type?: string;
    models?: string;
    skillNames?: string[];
    saveSkillDefaults?: boolean;
    saveDefaults?: boolean;
    skipDialog?: boolean;
    intent?: string;
    focus?: string;
    saving?: boolean;
    error?: string;
    autoSaveLearnedRules?: boolean;
    delivery?: string;
    commentConcurrency?: number;
    instructionMappings?: Array<{ pathPrefix: string; instructionRoot: string; splitLanguageSpecific: boolean }>;
    revisionId?: string;
    model?: string;
    transport?: string;
    keepSessions?: boolean;
}

interface RuntimeState {
    [key: string]: unknown;
    review: Record<string, unknown> & { reviewId: string; scope?: string; threads: Array<{ status: string; messages: unknown[] }> };
    dialog: DialogState | null;
    settings: Record<string, unknown> & { autoSaveLearnedRules?: boolean; delivery: string; configured: boolean; repoName?: string } | null | undefined;
    skillOverrides: Map<string, Set<string>>;
    open: Set<string>;
    expanded: Set<string>;
    collapsedThreads: Set<string>;
    focusedComposer: string | null;
    approving: Set<string>;
    agentReviewAvailable: boolean;
    agentReviewSettingsAvailable: boolean;
    reviewSkillsAvailable: boolean;
    agentReviewSettings: { models: string[]; focus: string; intent?: string; skipDialog: boolean; triageMode?: string } | null;
    agentReviewSettingsError?: string;
    agentReviewSuggestedModels?: string[];
    busy?: boolean | null;
    startingReview?: boolean;
    switching?: boolean;
    submitting?: boolean;
    snapshot?: { revisionId?: string; files?: unknown[] };
    view?: { type?: string };
}

type MockFetch = (url: string, options?: { method?: string; body?: string }) => Promise<unknown>;
type CapturedPost = [string, ...unknown[]];
type MockFocusable = {
    focus?: MockNode["focus"];
    checked?: boolean;
    tagName?: string;
    dataset?: Record<string, string>;
    selectionStart?: number;
    selectionEnd?: number;
};

interface LoadedApp {
    document: {
        addEventListener: () => void;
        querySelector: (selector: string) => MockNode;
        querySelectorAll: (selector: string) => MockFocusable[];
        activeElement: MockFocusable | null;
    };
    sessionStorage: ReturnType<typeof mockStorage>;
    localStorage: ReturnType<typeof mockStorage>;
    focused: string[];
    node: (selector: string) => MockNode;
    state: RuntimeState;
    run: {
        (code: "onClick" | "onInput" | "onChange" | "onKeyDown" | "trapTab"): (event: unknown) => unknown;
        <T = string>(code: string): T;
    };
    read: <T = unknown,>(expression: string) => T;
}

function mockStorage() {
    const items = new Map<string, string>();
    return {
        items,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, String(value)),
        removeItem: (key: string) => items.delete(key),
    };
}

async function loadApp(globals: Record<string, unknown> & { fetch?: MockFetch } = {}): Promise<LoadedApp> {
    const nodes = new Map<string, MockNode>();
    const focused: string[] = [];
    const node = (selector: string): MockNode => {
        if (!nodes.has(selector)) {
            let element: MockNode;
            element = Object.assign(new MockElement(), {
                innerHTML: "", textContent: "", className: "", hidden: false, inert: false, scrollTop: 0,
                insertAdjacentHTML: (_position: InsertPosition, html: string) => { element.innerHTML = html + element.innerHTML; },
                focus: () => focused.push(selector),
                // Page-level mock nodes sit outside any fold.
                closest: (ancestor: string) => ancestor.startsWith("details") ? null : element,
                setSelectionRange: (start: number, end: number) => { element.selectionRange = [start, end]; },
            });
            nodes.set(selector, element);
        }
        const found = nodes.get(selector);
        if (!found) throw new Error(`Missing mock node: ${selector}`);
        return found;
    };
    const document = { addEventListener() {}, querySelector: node, querySelectorAll: (_selector: string) => [] as MockFocusable[], activeElement: null as MockFocusable | null };
    const sessionStorage = mockStorage();
    const localStorage = (globals.localStorage as ReturnType<typeof mockStorage> | undefined) ?? mockStorage();
    const context = vm.createContext({
        URLSearchParams, location: { search: "" }, document, localStorage, sessionStorage,
        window: { setTimeout: () => 0 }, setInterval() {}, setTimeout: () => 0, clearTimeout() {}, ...globals,
    });
    await runApp(context);
    return {
        document, sessionStorage, localStorage, focused, node,
        state: vm.runInContext("state", context) as RuntimeState,
            run: Object.assign((code: string) => vm.runInContext(code, context) as unknown, {}) as LoadedApp["run"],
        read: <T = unknown,>(expression: string) => JSON.parse(vm.runInContext(`JSON.stringify(${expression})`, context)) as T,
    };
}

function renderMessage(app: LoadedApp, message: unknown): string {
    return app.run(`(() => {
        const thread = {
            threadId: "test-message", kind: "overview", status: "active", author: "user", createdAt: "",
            anchor: null, location: null, messages: [${JSON.stringify(message)}],
        };
        return messageHtml(threadView(thread, threadViewContext()).messages[0]);
    })()`);
}

function renderDelivery(app: LoadedApp, message: unknown): string {
    return app.run(`(() => {
        const thread = {
            threadId: "test-delivery", kind: "overview", status: "active", author: "user", createdAt: "",
            anchor: null, location: null, messages: [${JSON.stringify(message)}],
        };
        return deliveryHtml(threadView(thread, threadViewContext()).messages[0].delivery);
    })()`);
}

const reviewFixture = (overrides: Record<string, unknown> = {}) => ({
    reviewId: "r", title: "Feature work", repoRoot: "C:\\repo", base: "main", branch: "feature", scope: "all", currentRevisionId: "r1",
    revisions: [{ revisionId: "r1", files: 2, additions: 3, deletions: 1, createdAt: "2026-01-01T00:00:00Z" }],
    git: { branch: "feature", headCommit: "abc", baseCommit: "def", upstream: { name: "origin/feature", ahead: 1, behind: 2 }, uncommittedFiles: 3 },
    threads: [], lessons: [],
    ...overrides,
});
const settingsFixture = (overrides: Record<string, unknown> = {}) => ({ repoName: "repo", autoSaveLearnedRules: false, delivery: "immediate", instructionMappings: [], configured: false, dismissed: false, ...overrides });

test("agent reply renders Markdown issue links as external anchors", async () => {
    const app = await loadApp();
    const body = "See [#31](https://github.com/SergeyTeplyakov/Self-Review/issues/31) and "
        + "[**docs & notes**](http://example.test/a(b)?x=1&y=2 \"References\").";
    const message = { messageId: "reply", author: "agent", body, createdAt: "2026-01-01T00:00:00Z" };
    const html = renderMessage(app, message);
    assert.ok(html.includes('<a href="https://github.com/SergeyTeplyakov/Self-Review/issues/31" target="_blank" rel="noopener noreferrer" data-external-link>#31</a>'));
    assert.ok(html.includes('<a href="http://example.test/a(b)?x=1&amp;y=2" target="_blank" rel="noopener noreferrer" data-external-link><strong>docs &amp; notes</strong></a>'));
});

test("state and lessons from an older server need no learned-rule destination fields", async () => {
    const app = await loadApp();
    const legacyLesson = {
        lessonId: "lesson", messageId: "message", scope: "repo", rule: "Keep pull requests focused.",
        savedTo: null, threadId: "thread", createdAt: "2026-01-01T00:00:00Z",
    };
    const legacyReview = reviewFixture({ lessons: [legacyLesson] });
    assert.equal(app.run(`isLesson(${JSON.stringify(legacyLesson)})`), true);
    assert.equal(app.run(`isStateResponse(${JSON.stringify({ review: legacyReview })})`), true);
});

test("reply Markdown respects matching code delimiters and escaped URL punctuation", async () => {
    const app = await loadApp();
    const body = "``literal ` [not a link](https://example.test/)`` and [ref](https://example.test/a\\(b\\))";
    const html = app.run(`md(${JSON.stringify(body)})`);
    assert.ok(html.includes("<code>literal ` [not a link](https://example.test/)</code>"));
    assert.equal(html.match(/<a\b/g)?.length, 1);
    assert.match(html, /href="https:\/\/example\.test\/a\(b\)"/);
});

test("very long Markdown lines fall back to escaped text", async () => {
    const app = await loadApp();
    const line = "[details](https://example.test/) " + "x".repeat(5000) + " <literal>";
    assert.equal(app.run(`md(${JSON.stringify(line)})`), `<div class="md"><p>${line.replace("<literal>", "&lt;literal&gt;")}</p></div>`);
});

test("reply Markdown respects code inside bold and balanced link labels", async () => {
    const app = await loadApp();
    const body = "**Use `** [#31](https://example.test/)` literally**\n"
        + "[`T[]`](https://example.test/types) [array[i]](https://example.test/arrays) "
        + "[`x]` and \\[y\\]](https://example.test/brackets)";
    const html = app.run(`md(${JSON.stringify(body)})`);
    assert.ok(html.includes("<strong>Use <code>** [#31](https://example.test/)</code> literally</strong>"));
    assert.equal(html.match(/<a\b/g)?.length, 3);
    assert.ok(html.includes("data-external-link><code>T[]</code></a>"));
    assert.ok(html.includes("data-external-link>array[i]</a>"));
    assert.ok(html.includes("data-external-link><code>x]</code> and [y]</a>"));
});

test("reply Markdown accepts angle destinations and decodes references before validating URLs", async () => {
    const app = await loadApp();
    const references = new Map([["&amp;", "&"], ["&#x32;", "2"], ["&colon;", ":"]]);
    Object.assign(app.document, { createElement: (tag: string) => {
        assert.equal(tag, "textarea");
        return {
            value: "",
            set innerHTML(reference: string) {
                assert.ok(references.has(reference), "only a single known reference reaches the decoder");
                this.value = references.get(reference) ?? "";
            },
        };
    } });
    const body = "[issue](<https://example.test/a b>) [search](https://example.test/?q=one&amp;page=&#x32;) "
        + "[literal](https://example.test/?q=one\\&amp;page=2) [local](file&colon;///tmp/notes)";
    const html = app.run(`md(${JSON.stringify(body)})`);
    assert.equal(html.match(/<a\b/g)?.length, 3);
    assert.match(html, /href="https:\/\/example\.test\/a%20b"/);
    assert.match(html, /href="https:\/\/example\.test\/\?q=one&amp;page=2"/);
    assert.match(html, /href="https:\/\/example\.test\/\?q=one&amp;amp;page=2"/);
    assert.match(html, /\[local\]\(file&amp;colon;\/\/\/tmp\/notes\)/);
});

test("agent reply keeps non-web destinations, raw HTML and code inert", async () => {
    const app = await loadApp();
    const body = [
        "[local](//example.test/path) [file](file:///temp/notes) [bad](https://)",
        '<b>raw markup</b> [<i>label</i>](https://example.test/)',
        '![image](https://example.test/pixel.png) `[code](https://example.test/)`',
        "```md\n[fenced](https://example.test/)\n```",
    ].join("\n");
    const message = { messageId: "reply", author: "agent", body, createdAt: "2026-01-01T00:00:00Z" };
    const html = renderMessage(app, message);
    assert.equal(html.match(/<a\b/g)?.length, 1, "only the valid link becomes an anchor");
    assert.doesNotMatch(html, /<(?:b|i|img)\b/);
    assert.ok(html.includes("[local](//example.test/path) [file](file:///temp/notes) [bad](https://)"));
    assert.ok(html.includes("&lt;b&gt;raw markup&lt;/b&gt;"));
    assert.ok(html.includes("&lt;i&gt;label&lt;/i&gt;</a>"));
    assert.ok(html.includes("<code>[code](https://example.test/)</code>"));
    assert.ok(html.includes("<pre><code>[fenced](https://example.test/)</code></pre>"));
});

test("tree root and root folder use the repository identity, retaining the checkout tooltip", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ repoRoot: "C:\\worktrees\\generated-workspace-id" });
    app.state.snapshot = { revisionId: "r1", files: [] };
    for (const name of ["Self-Review", "local-repo", "Repo <name>"]) {
        app.state.settings = settingsFixture({ repoName: name });
        const escaped = name.replace("<", "&lt;").replace(">", "&gt;");
        const tree = app.run<string>('(() => { const out = []; treeHtml(buildTree([]), 0, out, new Map()); return out.join(""); })()');
        assert.ok(tree.includes(`<span class="name">${escaped}</span>`));
        assert.ok(tree.includes('title="C:\\worktrees\\generated-workspace-id'));
        assert.ok(app.run<string>('folderView("")').includes(`<span class="path">${escaped}</span>`));
    }
    app.state.settings = null;
    assert.equal(app.run('buildTree([]).name'), "generated-workspace-id", "older providers without settings retain the checkout fallback");
});

const jsonResponse = (data: unknown, status = 200) => ({ ok: status < 400, status, statusText: status < 400 ? "OK" : "Error", json: async () => data });

test("reply and PR links prevent canvas navigation and ask the provider to open the external browser", async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = [];
    const app = await loadApp({ fetch: async (url, opts) => {
        requests.push({ url, method: opts?.method, body: opts?.body });
        return jsonResponse({ ok: true });
    } });
    const href = "https://example.test/a?x=1&y=2";
    const message = {
        messageId: "reply", author: "agent", body: "Result", createdAt: "2026-01-01T00:00:00Z",
        verification: `[Verification run](${href})`,
    };
    assert.match(renderMessage(app, message),
        /<div class="verification">Verification: <a [^>]+ data-external-link>Verification run<\/a>/);
    const link = Object.assign(new MockElement("A"), { href });
    const target = new MockElement("STRONG");
    target.closest = (selector) => selector === "a[data-external-link][href]" ? link : null;
    let prevented = 0;
    const preventDefault = () => { prevented++; };
    app.state.agentActivityOpen = true;
    await app.run("onClick")({ target, preventDefault });
    assert.equal(app.state.agentActivityOpen, false, "opening an outside link dismisses the activity panel");
    const openPR = Object.assign(new MockElement("A"), { href: "https://github.com/example/repo/pull/42" });
    openPR.closest = (selector) => selector === "a[data-external-link][href]" ? openPR : null;
    await app.run("onClick")({ target: openPR, preventDefault });
    assert.equal(prevented, 2);
    assert.deepEqual(requests, [href, openPR.href].map(url => ({
        url: "/api/open-comment-link", method: "POST", body: JSON.stringify({ url }),
    })));
});

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
}

test("in-flight content stays with its review cache, including a return to the same review", async () => {
    const [file] = parseUnifiedDiff("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n");
    for (const nextReviewId of ["other", "r"]) {
        const oldResponse = deferred<ReturnType<typeof jsonResponse>>();
        let requests = 0;
        const app = await loadApp({ fetch: async (url) => {
            assert.equal(url, "/api/content/r1?path=a.ts");
            requests++;
            return requests === 1 ? oldResponse.promise : jsonResponse({ available: true, lines: ["b", "new scope"] });
        } });
        app.state.review = reviewFixture();
        const oldLoad = app.run<Promise<void>>(`loadContent("r1", ${JSON.stringify(file)})`);
        app.run("resetForReview()");
        app.state.review = reviewFixture({ reviewId: nextReviewId });
        const newLoad = app.run<Promise<void>>(`loadContent("r1", ${JSON.stringify(file)})`);
        assert.equal(requests, 2, "a different cache must start its own request");
        await newLoad;
        oldResponse.resolve(jsonResponse({ available: true, lines: ["b", "old scope"] }));
        await oldLoad;
        const entry = JSON.stringify(app.read('state.content.get("r1:a.ts")'));
        assert.match(entry, /new scope/);
        assert.doesNotMatch(entry, /old scope/);
    }
});

test("navigation during preload waits for the newly selected file before publishing the snapshot", async () => {
    const files = parseUnifiedDiff(["a.ts", "b.ts"].map((file) =>
        `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-a\n+b\n`).join(""));
    const aStarted = deferred<void>();
    const bStarted = deferred<void>();
    const aResponse = deferred<ReturnType<typeof jsonResponse>>();
    const bResponse = deferred<ReturnType<typeof jsonResponse>>();
    const app = await loadApp({ fetch: async (url) => {
        if (url === "/api/state") return jsonResponse({ review: reviewFixture({ currentRevisionId: "r2" }) });
        if (url === "/api/snapshot/r2") return jsonResponse({ revisionId: "r2", files });
        if (url === "/api/content/r2?path=a.ts") { aStarted.resolve(); return aResponse.promise; }
        if (url === "/api/content/r2?path=b.ts") { bStarted.resolve(); return bResponse.promise; }
        throw new Error(`Unexpected request ${url}`);
    } });
    app.state.review = reviewFixture();
    app.state.snapshot = { revisionId: "r1", files };
    app.run(`state.view = { type: "file", path: "a.ts" }; var published = [];
        render = () => published.push({ path: state.view.path, content: state.content.get(state.snapshot.revisionId + ":" + state.view.path)?.status });`);
    const loading = app.run<Promise<void>>("loadState({ background: true })");
    await aStarted.promise;
    app.run('state.view = { type: "file", path: "b.ts" }');
    aResponse.resolve(jsonResponse({ available: true, lines: ["b"] }));
    await Promise.race([bStarted.promise, loading]);
    assert.deepEqual(app.read("published"), [], "publishing must wait for file B's full content");
    assert.equal(app.state.snapshot?.revisionId, "r1");
    bResponse.resolve(jsonResponse({ available: true, lines: ["b"] }));
    await loading;
    assert.deepEqual(app.read("published"), [{ path: "b.ts", content: "ready" }]);
});

test("loading waits for a matching snapshot and never publishes an SSE-invalidated Overview", async () => {
    const snapshotStarted = deferred<void>();
    const snapshot = deferred<ReturnType<typeof jsonResponse>>();
    let reads = 0;
    const app = await loadApp({ fetch: async (url) => {
        if (url === "/api/state") {
            reads++;
            return jsonResponse({ review: reviewFixture({
                currentRevisionId: reads === 1 ? "r1" : "r2",
                description: { version: reads, revisionId: reads === 1 ? "r1" : "r2", body: reads === 1 ? "Older overview" : "Current overview" },
            }) });
        }
        if (url === "/api/snapshot/r1") {
            snapshotStarted.resolve();
            return snapshot.promise;
        }
        if (url === "/api/snapshot/r2") return jsonResponse({ revisionId: "r2", files: [] });
        throw new Error(`Unexpected request ${url}`);
    } });
    app.run("var renderedDescriptions = []; render = () => { renderedDescriptions.push(state.review.description.body); };");
    const loading = app.run<Promise<void>>("loadState()");
    assert.match(app.node("#review-status").innerHTML, /Loading review and Overview/);
    await snapshotStarted.promise;
    assert.equal(app.read("state.review"), null, "neither the tree nor Overview is published without the snapshot");
    app.run("scheduleReload()");
    snapshot.resolve(jsonResponse({ revisionId: "r1", files: [] }));
    await loading;
    assert.deepEqual(app.read("renderedDescriptions"), ["Current overview"]);
    assert.equal(app.state.review.currentRevisionId, "r2");
    assert.equal(app.state.snapshot?.revisionId, "r2");
    assert.equal(app.node("#review-status").hidden, true);
});

test("a reload queued during failed state or snapshot requests is retried automatically", async () => {
    for (const failedRequest of ["state", "snapshot/r1"]) {
        const failure = deferred<ReturnType<typeof jsonResponse>>();
        const requestStarted = deferred<void>();
        let stateRequests = 0;
        let snapshotRequests = 0;
        const timers: Array<() => void> = [];
        const app = await loadApp({
            window: { setTimeout: (callback: () => void) => { timers.push(callback); return timers.length; } },
            fetch: async (url) => {
                if (url === "/api/state") {
                    stateRequests++;
                    if (failedRequest === "state" && stateRequests === 1) {
                        requestStarted.resolve();
                        return failure.promise;
                    }
                    const revision = failedRequest === "snapshot/r1" && stateRequests === 1 ? "r1" : "r2";
                    return jsonResponse({ review: reviewFixture({
                        currentRevisionId: revision,
                        description: { version: revision === "r1" ? 1 : 2, revisionId: revision, body: revision === "r1" ? "Old overview" : "Recovered overview" },
                    }) });
                }
                if (url === "/api/snapshot/r1") {
                    snapshotRequests++;
                    if (failedRequest === "snapshot/r1") {
                        requestStarted.resolve();
                        return failure.promise;
                    }
                    return jsonResponse({ revisionId: "r1", files: [] });
                }
                if (url === "/api/snapshot/r2") {
                    snapshotRequests++;
                    return jsonResponse({ revisionId: "r2", files: [] });
                }
                throw new Error(`Unexpected request ${url}`);
            },
        });
        app.run("renderRuler = () => {}");
        const initialLoad = app.run<Promise<void>>("loadState()");
        await requestStarted.promise;
        app.run("scheduleReload()");
        failure.resolve(jsonResponse({ error: { message: `temporary ${failedRequest} failure` } }, 503));
        await assert.rejects(initialLoad, new RegExp(`temporary ${failedRequest} failure`));

        assert.equal(timers.length, 1, "the failed load schedules the change-triggered retry");
        timers[0]?.();
        await app.run<Promise<void>>("loading");
        assert.equal(stateRequests, 2);
        assert.equal(app.state.review.currentRevisionId, "r2");
        assert.equal(app.read("state.review.description.body"), "Recovered overview");
        assert.equal(app.node("#review-status").hidden, true);
        if (failedRequest === "snapshot/r1") assert.equal(snapshotRequests, 2);
    }
});

test("refresh progress and load failure preserve the current view and composer DOM until a successful retry", async () => {
    let failed = false;
    let failureMessage = "offline <now>";
    let refresh: { status: string; error?: string } = { status: "refreshing" };
    const app = await loadApp({ fetch: async (url) => {
        if (failed) throw new Error(failureMessage);
        if (url === "/api/state") return jsonResponse({ review: reviewFixture(), refresh });
        throw new Error(`Unexpected request ${url}`);
    } });
    app.state.review = reviewFixture();
    app.state.snapshot = { revisionId: "r1", files: [] };
    app.state.view = { type: "overview" };
    const composer = Object.assign(Object.create(MockElement.prototype) as MockElement, {
        tagName: "TEXTAREA", value: "Keep this draft", dataset: { composer: "overview:new" }, selectionStart: 2, selectionEnd: 6,
    });
    app.document.activeElement = composer;
    app.localStorage.setItem("sr:r:draft:overview:new", "Keep this draft");
    const focusTarget = app.node('textarea[data-composer="overview:new"]');
    app.run("renderRuler = () => {}; globalThis.CSS = { escape: (value) => value };");
    await app.run("loadState()");
    assert.match(app.node("#review-status").innerHTML, /Refreshing review and Overview.*last loaded/);
    assert.match(app.node("#main").innerHTML, /<textarea data-composer="overview:new"[^>]*>Keep this draft<\/textarea>/);
    assert.ok(app.focused.includes('textarea[data-composer="overview:new"]'));
    assert.deepEqual(focusTarget.selectionRange, [2, 6]);
    failed = true;
    await assert.rejects(app.run<Promise<void>>("loadState()"), /offline/);
    assert.match(app.node("#review-status").innerHTML, /Could not load the current review.*offline &lt;now&gt;.*Retry/);
    failureMessage = "Invalid repository settings response.";
    await assert.rejects(app.run<Promise<void>>("loadState()"), /Invalid repository settings response/);
    const status = app.node("#review-status").innerHTML;
    assert.match(status, /Invalid repository settings response\. Showing the last loaded data/);
    assert.doesNotMatch(status, /response\.\./);
    assert.equal(app.node("#review-status").hidden, false);
    assert.equal(app.document.activeElement, composer);
    assert.equal(app.localStorage.getItem("sr:r:draft:overview:new"), "Keep this draft");
    assert.equal(app.state.view.type, "overview");
    failed = false;
    refresh = { status: "error", error: "Git capture failed" };
    await app.run("loadState()");
    assert.match(app.node("#review-status").innerHTML, /Git capture failed.*Retry/);
    refresh = { status: "idle" };
    await app.run("loadState()");
    assert.equal(app.node("#review-status").hidden, true);
});

test("invalid settings never commit a partial initial or replacement state", async () => {
    for (const alreadyLoaded of [false, true]) {
        const app = await loadApp({ fetch: async (url) => {
            if (url === "/api/state") return jsonResponse({
                review: reviewFixture({ reviewId: "new-review", currentRevisionId: "r2" }),
                settings: { ...settingsFixture(), delivery: "invalid" },
                extensionVersion: { version: "9.0.0", buildId: "abcdef012345" },
            });
            if (url === "/api/snapshot/r2") return jsonResponse({ revisionId: "r2", files: [] });
            throw new Error(`Unexpected request ${url}`);
        } });
        if (alreadyLoaded) {
            app.state.review = reviewFixture();
            app.state.snapshot = { revisionId: "r1", files: [] };
            app.state.settings = settingsFixture();
        }
        const before = app.read("JSON.stringify(state)");
        await assert.rejects(app.run<Promise<void>>("loadState()"), /Invalid repository settings response/);
        assert.equal(app.read("JSON.stringify(state)"), before, "all rendered state remains unchanged");
        const status = app.node("#review-status").innerHTML;
        assert.doesNotMatch(status, /response\.\./);
        assert.equal(status.includes("Showing the last loaded data."), alreadyLoaded);
    }
});

test("manual refresh shows progress before the server responds and reports capture failure", async () => {
    const response = deferred<ReturnType<typeof jsonResponse>>();
    const app = await loadApp({ fetch: async () => response.promise });
    app.state.review = reviewFixture();
    const refreshing = app.run<Promise<void>>("refreshReview()");
    assert.match(app.node("#review-status").innerHTML, /Refreshing review and Overview/);
    response.resolve(jsonResponse({ error: { message: "capture failed" } }, 500));
    await assert.rejects(refreshing, /capture failed/);
    assert.match(app.node("#review-status").innerHTML, /Could not refresh from the working tree.*capture failed.*Retry/);
});

test("refresh progress SSE updates the status without requesting a duplicate full state reload", async () => {
    let requests = 0;
    const app = await loadApp({ fetch: async () => { requests++; return jsonResponse({}); } });
    app.state.review = reviewFixture();
    app.run('onRefreshProgress({ data: JSON.stringify({ status: "refreshing" }) })');
    assert.match(app.node("#review-status").innerHTML, /Refreshing review and Overview/);
    app.run('onRefreshProgress({ data: JSON.stringify({ status: "error", error: "capture failed" }) })');
    assert.match(app.node("#review-status").innerHTML, /Could not refresh from the working tree.*capture failed.*Retry/);
    assert.equal(requests, 0);
});

test("bottom status bar shows the build date with its build ID available on hover and focus", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.extensionVersion = { version: "0.3.0", buildId: "a1b2c3d4e5f6" };
    app.state.settings = settingsFixture();
    app.run("refreshing = true; renderLoadStatus()");
    const status = app.node("#review-status");
    const loadingHtml = status.innerHTML;
    assert.match(loadingHtml, /Refreshing review and Overview/);
    assert.match(app.node("#review-status-controls").innerHTML, /v0\.3\.0 · build a1b2c3d4e5f6/, "without a build date the build ID stays visible");

    app.state.extensionVersion = { version: "0.3.0", buildId: "a1b2c3d4e5f6", builtAt: "2026-11-20T20:44:58.000Z" };
    app.state.settings = settingsFixture({ autoSaveLearnedRules: true, delivery: "batch" });
    app.run("renderLoadStatus()");
    assert.equal(status.innerHTML, loadingHtml, "updating footer controls preserves the in-progress status DOM");
    const footer = app.node("#review-status-controls").innerHTML;
    const label = new Date("2026-11-20T20:44:58.000Z").toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    assert.ok(footer.includes(`>v0.3.0 · ${label}</span>`), footer);
    assert.doesNotMatch(footer, />v0\.3\.0 · build/, "the build ID moves out of the visible label");
    assert.match(footer, /tabindex="0" title="Self-Review extension version 0\.3\.0, build a1b2c3d4e5f6, built 2026-11-20T20:44:58\.000Z" aria-label="[^"]*build a1b2c3d4e5f6/);
    assert.doesNotMatch(footer, /Delivery:|Auto-save learned rules:/);

    app.run('refreshing = false; refreshError = "capture failed"; renderLoadStatus()');
    assert.match(status.innerHTML, /capture failed.*Retry/);
});

test("the bottom bar shows the version reported by the serving extension after loading review state", async () => {
    const app = await loadApp({ fetch: async (url) => {
        if (url === "/api/state") return jsonResponse({
            review: reviewFixture({ repoRoot: "C:\\reviews\\unrelated-checkout" }),
            extensionVersion: { version: "0.3.0", buildId: "c0ffee123456" },
        });
        if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
        throw new Error(`Unexpected request ${url}`);
    } });
    app.run("renderRuler = () => {}");
    await app.run("loadState()");
    assert.match(app.node("#review-status-controls").innerHTML, /v0\.3\.0 · build c0ffee123456/);
});

test("missing and older descriptions are not presented as pending generation or current content", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    assert.match(app.run("overviewView()"), /No saved description\. Descriptions are not generated automatically/);
    app.state.review = reviewFixture({ description: { version: 1, revisionId: "r0", body: "Original purpose" } });
    assert.match(app.run("overviewView()"), /Earlier diff: description has not been updated for the current revision/);
});

test("an empty Overview hides earlier work and idle counters until files return in either scope", async () => {
    const app = await loadApp();
    const description = { version: 12, revisionId: "r426", body: "Earlier work" };
    const threads = Array.from({ length: 6 }, (_, i) => ({
        threadId: `old-${i}`, status: "resolved", kind: "line",
        agentReview: { runId: "old", revisionId: "r426", model: "reviewer", category: "bug", severity: "required" },
        messages: [{ messageId: `m${i}`, author: "agent", body: "Old discussion", createdAt: "2026-01-01T00:00:00Z" }],
    }));
    for (const scope of ["all", "pending"]) {
        app.state.review = reviewFixture({ scope, currentRevisionId: "r624", description, threads });
        app.state.snapshot = { revisionId: "r624", files: [] };
        const empty = app.run("overviewView()");
        assert.match(empty, scope === "all" ? /No changes to review/ : /Switch to All changes/);
        assert.equal(empty, app.run("emptyDiffHtml()"));
        app.run("renderSide()");
        assert.doesNotMatch(app.node("#side").innerHTML, /discussion-total/);

        app.state.snapshot = { revisionId: "r625", files: [{ path: "new.ts", status: "added", hunks: [], additions: 0, deletions: 0 }] };
        app.state.review.currentRevisionId = "r625";
        app.run(`fileFilters.query = "no-match"; renderSide()`);
        const side = app.node("#side").innerHTML;
        assert.match(side, /No matching files/);
        assert.equal(side.match(/0\/6 discussions/g)?.length, 2);
        assert.match(app.run("overviewView()"), /Closed threads \(6\)/);
        app.run(`fileFilters.query = ""`);
    }
});

test("an empty Overview keeps only a description saved for this revision", async () => {
    const app = await loadApp();
    app.state.snapshot = { revisionId: "r614", files: [] };
    app.state.review = reviewFixture({ currentRevisionId: "r614", description: { version: 12, revisionId: "r614", body: "Current note" } });
    const current = app.run("overviewView()");
    assert.doesNotMatch(current, /Change overview|Previous overview|Earlier diff|Overall discussion|textarea/);
    assert.match(current, /Saved overview[\s\S]*Current note/);
    app.state.review = reviewFixture({ currentRevisionId: "r614" });
    assert.equal(app.run("overviewView()"), app.run("emptyDiffHtml()"));
});

test("an empty Overview retains active discussions, drafts, attachments and delivery recovery, not unrelated history", async () => {
    const app = await loadApp();
    const thread = (threadId: string, delivery = "replied", status = "closed", kind = "overview") => ({
        threadId, kind, status,
        messages: [{ messageId: threadId, author: "user", body: threadId, delivery: { state: delivery }, createdAt: "2026-01-01" }],
    });
    app.state.review = reviewFixture({ threads: [
        thread("question", "queued", "active"), thread("outside", "replied", "active", "line"),
        thread("reply"), thread("image"), thread("failed", "failed"), thread("held", "draft"),
        thread("queued", "queued"), thread("silent", "no-reply"), thread("history"),
    ] });
    app.state.snapshot = { files: [] };
    app.run(`setDraft("reply:reply", "Keep editing"); setDraftImages("reply:image", ["my-image"]); renderSide()`);
    assert.match(app.node("#side").innerHTML, /1\/9 discussions/);
    const html = app.run("overviewView()");
    assert.match(html, /Overall discussion[\s\S]*data-thread-id="question"/);
    assert.match(html, /Comments outside the current diff \(1\)[\s\S]*data-thread-id="outside"/);
    assert.match(html, /Keep editing[\s\S]*data-image="my-image"/);
    assert.match(html, /data-action="retry" data-message="failed"/);
    assert.match(html, /data-action="send-draft" data-message="held"/);
    assert.match(html, /data-thread-id="queued"[\s\S]*Queued for Copilot/);
    assert.match(html, /data-action="retry" data-message="silent"/);
    assert.doesNotMatch(html, /data-thread-id="history"|overview:new|Active threads/);
    app.run(`setDraftImages("overview:new", ["new-image"])`);
    assert.match(app.run("overviewView()"), /data-composer="overview:new"[\s\S]*data-image="new-image"/);
    app.run(`setDraftImages("overview:new", []); state.pending.set("overview:new", { error: "Save failed" })`);
    assert.match(app.run("overviewView()"), /Save failed/);
});

test("an empty refresh preserves focus on a blank reply in a manually expanded discussion", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: [{ threadId: "old", kind: "overview", status: "resolved", messages: [] }] });
    app.state.snapshot = { files: [{ path: "a.ts", hunks: [], additions: 0, deletions: 0 }] };
    app.run(`renderRuler = () => {}; globalThis.CSS = { escape: (value) => value }; state.expanded.add("old"); render()`);
    app.document.activeElement = Object.assign(Object.create(MockElement.prototype) as MockElement, {
        tagName: "TEXTAREA", dataset: { composer: "reply:old" }, value: "", selectionStart: 0, selectionEnd: 0,
    });
    app.state.snapshot = { files: [] };
    app.run("render()");
    assert.match(app.node("#main").innerHTML, /textarea data-composer="reply:old"/);
    assert.ok(app.focused.includes('textarea[data-composer="reply:old"]'));
    app.document.activeElement = null;
    assert.equal(app.run("overviewView()"), app.run("emptyDiffHtml()"));
});

test("a linked discussion survives the last file leaving the diff", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: ["linked", "other"].map(threadId => ({
        threadId, kind: "overview", status: "resolved", messages: [],
    })) });
    app.state.snapshot = { files: [{ path: "new.ts", hunks: [], additions: 0, deletions: 0 }] };
    app.run(`renderRuler = () => {}; revealPendingJump = () => {}; jumpToThread("linked")`);
    assert.match(app.node("#main").innerHTML, /data-thread-id="other"/);
    app.state.snapshot = { files: [] };
    app.run("render()");
    assert.match(app.node("#main").innerHTML, /data-thread-id="linked"/);
    assert.doesNotMatch(app.node("#main").innerHTML, /data-thread-id="other"/);
});

test("a linked file discussion survives file and folder fallback until navigation", async () => {
    for (const start of ["overview", "folder"]) {
        const app = await loadApp();
        const path = "src/new.ts";
        app.state.review = reviewFixture({ threads: ["linked", "other"].map(threadId => ({
            threadId, kind: "file", location: { path, state: "current" }, status: "resolved", messages: [],
        })) });
        app.state.snapshot = { files: [{ path, hunks: [], additions: 0, deletions: 0 }] };
        if (start === "folder") app.run(`state.view = { type: "folder", path: "src" }`);
        app.run(`renderRuler = () => {}; revealPendingJump = () => {}; jumpToThread("linked"); state.pendingJump = null`);
        assert.equal(app.read("state.view.type"), start === "folder" ? "folder" : "file");
        app.state.snapshot = { files: [] };
        app.run("render()");
        assert.match(app.node("#main").innerHTML, /data-thread-id="linked"/);
        assert.doesNotMatch(app.node("#main").innerHTML, /data-thread-id="other"/);
        app.run(`navigate({ type: "overview" })`);
        assert.equal(app.node("#main").innerHTML, app.run("emptyDiffHtml()"));
    }
});

test("following a link to a closed discussion on an empty diff reveals only that thread", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: ["linked", "other"].map(threadId => ({
        threadId, kind: "overview", status: "resolved", messages: [{ author: "agent", body: threadId, createdAt: "2026-01-01" }],
    })) });
    app.state.snapshot = { files: [] };
    app.run(`renderRuler = () => {}; revealPendingJump = () => {}; jumpToThread("linked")`);
    assert.match(app.node("#main").innerHTML, /data-thread-id="linked"/);
    await clicker(app)("toggle", { thread: "linked" });
    assert.match(app.node("#main").innerHTML, /data-thread="linked" aria-expanded="false">Show/);
    assert.doesNotMatch(app.node("#main").innerHTML, /data-thread-id="other"/);
    await clicker(app)("toggle", { thread: "linked" });
    assert.match(app.node("#main").innerHTML, /data-thread="linked" aria-expanded="true">Hide/);
    assert.doesNotMatch(app.node("#main").innerHTML, /data-thread-id="other"/);
    app.run(`navigate({ type: "overview" })`);
    assert.equal(app.node("#main").innerHTML, app.run("emptyDiffHtml()"));
});

const clicker = (app: LoadedApp) => (action: string, dataset: Record<string, string> = {}) => {
    const target = Object.assign(new MockElement("BUTTON"), { dataset: { action, ...dataset } });
    target.closest = () => target;
    return app.run("onClick")({ target });
};

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

const dialog = (app: LoadedApp): DialogState => required(app.state.dialog);

function requestBody(options: { method?: string; body?: string } | undefined): Record<string, unknown> {
    const body: unknown = JSON.parse(options?.body ?? "{}");
    assert.ok(typeof body === "object" && body !== null && !Array.isArray(body));
    return body as Record<string, unknown>;
}

function capturedBody(posts: CapturedPost[], index = -1): Record<string, unknown> {
    const post = required(posts.at(index));
    const body = post.at(-1);
    assert.ok(typeof body === "object" && body !== null && !Array.isArray(body));
    return body as Record<string, unknown>;
}

test("tree rows and file headers reveal the file in the platform file manager and report a folder fallback", async () => {
    const requests: Array<{ url: string; body?: string }> = [];
    let selected = true;
    const app = await loadApp({
        navigator: { platform: "Win32" },
        fetch: async (url, opts) => {
            requests.push({ url, body: opts?.body });
            return jsonResponse({ ok: true, selected });
        },
    });
    app.state.review = reviewFixture();
    const file = { path: "src/a b.ts", status: "modified", additions: 1, deletions: 0, hunks: [] };
    app.state.snapshot = { revisionId: "r1", files: [file] };
    const tree = app.run<string>(`(() => { const out = []; treeHtml(buildTree(${JSON.stringify([file])}), 0, out, new Map()); return out.join(""); })()`);
    assert.match(tree, /<button type="button" class="reveal-file tree" data-action="reveal-file" data-path="src\/a b\.ts" title="Reveal in File Explorer" aria-label="Reveal in File Explorer: src\/a b\.ts" tabindex="-1">/);
    assert.match(app.run<string>(`revealButtonHtml("x.ts", "head")`), /class="reveal-file head"[^>]*title="Reveal in File Explorer"(?![^>]*tabindex)/);
    app.run(`globalThis.navigator = { platform: "MacIntel" }`);
    assert.match(app.run<string>(`revealButtonHtml("x.ts", "head")`), /title="Reveal in Finder"/);

    const click = clicker(app);
    await click("reveal-file", { path: "src/a b.ts" });
    assert.equal(app.node("#toast").textContent, "");
    selected = false;
    await click("reveal-file", { path: "src/gone.ts" });
    assert.deepEqual(requests, [
        { url: "/api/reveal-file", body: JSON.stringify({ path: "src/a b.ts" }) },
        { url: "/api/reveal-file", body: JSON.stringify({ path: "src/gone.ts" }) },
    ]);
    assert.equal(app.node("#toast").textContent, "src/gone.ts is not on disk, so its nearest folder was opened.");
});

test("Discussion context is built only by screens that consume it", async () => {
    const calls: Array<string | undefined> = [];
    const app = await loadApp({ recordThreadContext: (view: string | undefined) => calls.push(view) });
    app.state.review = reviewFixture({
        completions: [{ completionId: "c1", revisionId: "r1", createdAt: "2026-01-01T00:00:00Z" }],
    });
    app.run(`
        const buildThreadContext = threadViewContext;
        threadViewContext = (view) => {
            recordThreadContext(view);
            return buildThreadContext(view);
        };
        historyView = () => "<p>History</p>";
    `);
    for (const type of ["lessons", "history"] as const) {
        app.state.view = { type };
        app.run("renderMain()");
        assert.deepEqual(calls, [], `${type} has no Discussion context consumer`);
    }
    for (const type of ["agent-comments", "overview"] as const) {
        calls.length = 0;
        app.state.view = { type };
        app.run("renderMain()");
        assert.deepEqual(calls, [type], `${type} builds one context with its own location rules`);
    }
});

test("active threads can be collapsed and expanded without changing their status or replies", async () => {
    const thread = {
        threadId: "t1", kind: "line", status: "active",
        location: { path: "src/a.cs", side: "new", startLine: 10, endLine: 10, state: "current" },
        messages: [
            { messageId: "m1", author: "user", body: "Please explain this line.", createdAt: "2026-01-01T00:00:00Z" },
            { messageId: "m2", author: "agent", body: "It handles the retry.", createdAt: "2026-01-01T00:01:00Z" },
        ],
    };
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: [thread] });
    app.state.snapshot = { revisionId: "r1", files: [] };
    const html = () => app.run<string>('threadHtml(state.review.threads[0])');
    const click = clicker(app);

    assert.match(html(), /aria-expanded="true">Hide/);
    await click("toggle", { thread: "t1" });
    assert.match(html(), /class="thread collapsed"/);
    assert.match(html(), /aria-expanded="false">Show/);
    assert.equal(app.state.review.threads[0].status, "active");
    assert.equal(app.state.review.threads[0].messages.length, 2);

    await click("toggle", { thread: "t1" });
    assert.doesNotMatch(html(), /class="thread collapsed"/);
    assert.match(html(), /aria-expanded="true">Hide/);
    assert.equal(app.state.review.threads[0].status, "active");
    assert.equal(app.state.review.threads[0].messages.length, 2);
});

test("toggling a default-collapsed Discussion records expansion without an explicit collapse override", async () => {
    const thread = {
        threadId: "t1", kind: "line", status: "resolved",
        location: { path: "src/a.cs", side: "new", startLine: 10, endLine: 10, state: "current" },
        messages: [{ messageId: "m1", author: "user", body: "A comment", createdAt: "2026-01-01T00:00:00Z" }],
    };
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: [thread] });
    app.state.snapshot = { revisionId: "r1", files: [] };
    const click = clicker(app);

    await click("toggle", { thread: "t1" });
    assert.equal(app.state.expanded.has("t1"), true);
    assert.equal(app.state.collapsedThreads.has("t1"), false);
    await click("toggle", { thread: "t1" });
    assert.equal(app.state.expanded.has("t1"), false);
    assert.equal(app.state.collapsedThreads.has("t1"), false);
});

test("an outdated thread keeps its unfinished reply visible and labels it if manually collapsed", async () => {
    const thread = {
        threadId: "t1", kind: "line", status: "active",
        location: { path: "src/a.cs", side: "new", startLine: 10, endLine: 10, state: "current" },
        messages: [{ messageId: "m1", author: "user", body: "A comment", createdAt: "2026-01-01T00:00:00Z" }],
    };
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: [thread] });
    app.state.snapshot = { revisionId: "r1", files: [] };
    app.run('setDraft("reply:t1", "Unfinished reply")');
    thread.location.state = "outdated";
    const html = () => app.run<string>("threadHtml(state.review.threads[0])");

    assert.match(html(), /Unfinished reply<\/textarea>/);
    await clicker(app)("toggle", { thread: "t1" });
    assert.match(html(), /Unposted reply/);
    assert.match(html(), /aria-expanded="false">Show/);
    await clicker(app)("toggle", { thread: "t1" });
    assert.match(html(), /aria-expanded="true">Hide/);
});

test("a changed agent-finding anchor stays expanded and offers rechecking without declaring the claim obsolete", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ currentRevisionId: "r2", threads: [{
        threadId: "t1", kind: "line", status: "active",
        location: { path: "src/a.cs", side: "new", startLine: 10, endLine: 10, state: "outdated" },
        messages: [{ messageId: "m1", author: "agent", body: "Check the caller.", createdAt: "2026-01-01T00:00:00Z" }],
        agentReview: { runId: "run", revisionId: "r1", model: "reviewer", category: "bug", severity: "required",
            assessment: "confirmed", evidence: { source: "caller", baseline: "base", validation: "checked" } },
    }] });
    app.state.snapshot = { revisionId: "r2", files: [] };
    const html = () => app.run<string>("threadHtml(state.review.threads[0])");
    assert.match(html(), />Original code changed<\/span>/);
    assert.match(html(), /data-action="approve-finding"[^>]*data-revalidate="true"[^>]*>Recheck &amp; apply/);
    assert.doesNotMatch(html(), />Outdated<\/span>/);
    await clicker(app)("toggle", { thread: "t1" });
    assert.match(html(), /aria-expanded="false">Show/);
    assert.equal(app.state.review.threads[0].status, "active");
});

test("an unposted reply can be recovered when its thread is outside the current view", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({ threads: [{
        threadId: "t1", kind: "line", status: "active",
        location: { path: "src/a.cs", side: "new", startLine: 10, endLine: 10, state: "outdated" },
        messages: [{ messageId: "m1", author: "user", body: "A comment", createdAt: "2026-01-01T00:00:00Z" }],
    }] });
    app.state.snapshot = { revisionId: "r2", files: [] };
    app.run('setDraft("reply:t1", "Unfinished reply"); renderMain = () => { $("#main").innerHTML = "Other files remain"; return true; }; renderRuler = () => {}; render();');
    assert.match(app.node("#main").innerHTML, /data-action="jump" data-thread="t1"[^>]*>Resume reply/);
    app.document.querySelectorAll = (selector) => selector === "#main [data-thread-id]" ? [{ dataset: { threadId: "t1" } }] : [];
    app.run("render()");
    assert.doesNotMatch(app.node("#main").innerHTML, /Resume reply/);
});

test("composer rerenders preserve leading newlines in both new comments and replies", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    for (const [key, options] of [
        ["file:file.ts", '{ kind: "file", path: "file.ts" }'], ["reply:t1", "{}"],
    ]) {
        app.run(`setDraft(${JSON.stringify(key)}, "\\n\\nDraft & <text>")`);
        const html = app.run<string>(`composerHtml(${JSON.stringify(key)}, ${options})`);
        // The HTML parser removes exactly one leading LF in a textarea.
        assert.match(html, /<textarea[^>]*>\n\n\nDraft &amp; &lt;text&gt;<\/textarea>/);
    }
});

test("an empty reply box is one line until opened and stays vertically resizable in both states", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const html = app.run<string>('composerHtml("reply:t1", {})');
    assert.match(html, /^<div class="composer" [^>]*><textarea[^>]*\brows="1"/);
    const css = await readFile(new URL("../dist/web/styles.css", import.meta.url), "utf8");
    const rule = (selector: string) => required(css.match(new RegExp(`${selector.replace(/[.()]/g, "\\$&")}\\s*\\{([^}]*)\\}`)))[1];
    assert.match(rule(".composer:not(.open) textarea"), /height:\s*34px/);
    assert.match(rule(".composer.open textarea"), /min-height:\s*80px/);
    assert.match(rule(".composer textarea"), /resize:\s*vertical/);
    for (const state of [".composer:not(.open) textarea", ".composer.open textarea"]) {
        assert.doesNotMatch(rule(state), /resize|max-height/, `${state} must not disable or cap resizing`);
    }
});

test("Tab accepts the highlighted / command like Enter; Shift+Tab and a hidden menu keep normal focus navigation", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const chosen: string[] = [];
    const option = (name: string, selected: boolean) => ({
        classList: { contains: (name: string) => name === "selected" && selected, toggle: () => false },
        click: () => chosen.push(name),
    });
    let options = [option("explain", false), option("learn", true)];
    let menuVisible = true;
    const menu = { querySelectorAll: () => options };
    const composer = { querySelector: (selector: string) => (menuVisible && selector === ".review-commands:not([hidden])" ? menu : null) };
    const textarea = { value: "/", dataset: { composer: "file:file.ts" }, closest: (selector: string) => (selector === ".composer" ? composer : null) };
    let prevented = 0;
    const press = (event: { key: string; shiftKey?: boolean }) => app.run("onKeyDown")({ target: textarea, preventDefault: () => prevented++, ...event });

    press({ key: "Tab" });
    assert.deepEqual(chosen, ["learn"], "Tab inserts the highlighted command");
    assert.equal(prevented, 1, "focus stays in the composer");

    options = [option("explain", false), option("learn", false)];
    press({ key: "Tab" });
    assert.deepEqual(chosen, ["learn", "explain"], "the first command is used when none is highlighted");
    assert.equal(prevented, 2);

    press({ key: "Tab", shiftKey: true });
    menuVisible = false;
    press({ key: "Tab" });
    assert.deepEqual(chosen, ["learn", "explain"], "Shift+Tab and Tab without the menu choose nothing");
    assert.equal(prevented, 2, "the browser keeps its usual focus navigation");
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const skillsApp = async (
    catalog: unknown,
    { fail = () => false, defaults }: { fail?: () => boolean; defaults?: RuntimeState["agentReviewSettings"] } = {},
) => {
    const posts: Array<[string, unknown]> = [];
    const app = await loadApp({ fetch: async (url: string, options?: { method?: string; body?: string }) => {
        if (options?.method === "POST") {
            const body: unknown = JSON.parse(options.body ?? "{}");
            posts.push([url, body]);
            return jsonResponse(url.includes("review-skills") ? catalog : typeof body === "object" && body !== null && "defaults" in body ? body.defaults : {});
        }
        if (fail()) throw new Error("Host discovery failed");
        return jsonResponse(catalog);
    } });
    app.run("loadState = async () => {}");
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettingsAvailable = true;
    app.state.reviewSkillsAvailable = true;
    if (defaults) app.state.agentReviewSettings = defaults;
    return { app, posts, click: clicker(app) };
};

const NAMES = ["code-review-and-quality", "code-simplification", "ponytail-review"];

test("status shows the parallel limit separately from queued, running and applying comments", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.settings = { ...settingsFixture(), commentConcurrency: 4 };
    app.state.review.threads = [{ status: "active", messages: [
        { delivery: { state: "queued" } }, { delivery: { state: "processing", parallel: true } },
        { delivery: { state: "processing", parallel: true } }, { delivery: { state: "draft" } },
    ] }];
    app.state.busy = true;
    const status = () => { app.run("renderTop()"); return app.node("#top").innerHTML; };
    assert.match(status(), /Parallelism: 4/);
    assert.match(status(), /Copilot working · comments: 1 queued · 2 running/);
    app.state.review.threads[0].messages = [{ delivery: { state: "processing", parallelPhase: "applying" } }];
    assert.match(status(), /0 queued · 0 running · 1 applying/);
    app.state.review.threads[0].messages = [{ delivery: { state: "queued", parallel: true } }];
    const waiting = status();
    assert.match(waiting, /Copilot busy · comments: 1 queued · 0 running/, "a busy conversation that has not started a comment is not working on it");
    assert.doesNotMatch(waiting, /Copilot working/);
    assert.match(waiting, /title="Copilot is finishing other work in this conversation\. Queued comments start when it picks them up\."/);
    app.state.review.threads = [];
    app.state.settings.commentConcurrency = 1;
    assert.doesNotMatch(status(), /Parallelism/);
    assert.match(status(), /Copilot busy<\/span>/);
});

test("the Parallelism badge opens the repository concurrency control and disappears after saving serial mode", async () => {
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse(settingsFixture({ commentConcurrency: 1 }));
    } });
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture({ commentConcurrency: 3 });
    app.run("renderTop()");
    const badge = required(app.node("#top").innerHTML.match(/<button\b[^>]*data-action="([^"]+)"[^>]*>Parallelism: 3<\/button>/));
    const click = clicker(app);
    await click(badge[1]);
    assert.match(app.node("#dialog").innerHTML, /<option value="3" selected>3<\/option>/);
    assert.equal(app.focused.at(-1), '#dialog select[name="commentConcurrency"]');
    await click("dialog-cancel");
    assert.equal(app.focused.at(-1), `[data-action="${badge[1]}"]`);
    assert.deepEqual(calls, []);

    await click(badge[1]);
    await app.run("onChange")({ target: { name: "commentConcurrency", value: "1" } });
    await click("dialog-save");
    assert.deepEqual(calls, [["POST", "/api/settings", { autoSaveLearnedRules: false, delivery: "immediate", commentConcurrency: 1 }]]);
    assert.doesNotMatch(app.node("#top").innerHTML, /Parallelism/);
    assert.equal(app.focused.at(-1), '[data-action="configure"]');
});

test("saving parallelism with parallel mode enabled restores focus to the badge", async () => {
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse(settingsFixture({ commentConcurrency: 2 }));
    } });
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture({ commentConcurrency: 3 });
    app.run("renderTop()");

    const click = clicker(app);
    await click("configure-parallelism");
    await app.run("onChange")({ target: { name: "commentConcurrency", value: "2" } });
    await click("dialog-save");

    assert.deepEqual(calls, [["POST", "/api/settings", { autoSaveLearnedRules: false, delivery: "immediate", commentConcurrency: 2 }]]);
    assert.match(app.node("#top").innerHTML, /Parallelism: 2/);
    assert.equal(app.focused.at(-1), '[data-action="configure-parallelism"]');
});

test("without a saved choice the canvas shows four concurrent comments and keeps that default until the user picks another limit", async () => {
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse(settingsFixture(calls.length > 1 ? { commentConcurrency: 1 } : {}));
    } });
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture();
    app.run("renderTop()");
    assert.match(app.node("#top").innerHTML, />Parallelism: 4<\/button>/);

    const click = clicker(app);
    await click("configure-parallelism");
    const dialog = app.node("#dialog").innerHTML;
    assert.match(dialog, /<option value="4" selected>4 \(default\)<\/option>/);
    assert.match(dialog, /<option value="1">1 \(serial\)<\/option>/);
    await click("dialog-save");
    assert.deepEqual(calls, [["POST", "/api/settings", { autoSaveLearnedRules: false, delivery: "immediate" }]],
        "saving without changing the limit leaves the repository on the default");
    assert.match(app.node("#top").innerHTML, />Parallelism: 4<\/button>/);

    await click("configure-parallelism");
    await app.run("onChange")({ target: { name: "commentConcurrency", value: "1" } });
    await click("dialog-save");
    assert.deepEqual(calls.at(-1), ["POST", "/api/settings", { autoSaveLearnedRules: false, delivery: "immediate", commentConcurrency: 1 }]);
    assert.doesNotMatch(app.node("#top").innerHTML, /Parallelism/);
});

const bundledCatalog = (selected = NAMES) => ({ bundled: true, selected, defaults: { selected, saved: selected !== NAMES }, skills: NAMES.map((name, i) => ({
    name, role: i === 2 ? "ponytail" : "review", title: name, summary: `Summary of ${name}`, modified: false, sha256: "0".repeat(64),
    upstream: { repository: i === 2 ? "https://github.com/DietrichGebert/ponytail" : "https://github.com/addyosmani/agent-skills", release: i === 2 ? "v5.3.3" : "0.6.15", releaseCommit: "1".repeat(40), path: `skills/${name}/SKILL.md`, fileCommit: "abcdef1234567890" },
    license: { spdx: "MIT", files: [] }, attribution: i === 1 ? "Adapted upstream from Anthropic's code-simplifier (Apache-2.0)." : null, selected: selected.includes(name),
})) });

test("Agent review settings has a heading, General and Review skills tabs, no Run button, and bundled skills on by default with provenance", async () => {
    const { app, posts, click } = await skillsApp(bundledCatalog());
    app.state.settings = settingsFixture();
    app.run("renderTop()");
    const top = app.node("#top").innerHTML;
    assert.doesNotMatch(top, /review-skills|Review skills/);
    assert.match(top, /<details class="review-settings-menu"><summary[^>]*>Settings<\/summary>.*data-action="agent-review-configure"[^>]*>Agent review settings/s);
    await click("agent-review-configure");
    await settle();
    let html = app.node("#dialog").innerHTML;
    assert.match(html, /<h2 id="dialog-title">Agent review settings<\/h2>/);
    assert.doesNotMatch(html, /agent-review-start|Run review/, "settings never start a review");
    assert.match(html, /role="tablist"/);
    assert.match(html, /id="review-tab-general"[^>]*aria-selected="true"[^>]*>General/);
    assert.match(html, /id="review-tab-skills"[^>]*aria-selected="false"[^>]*>Review skills/);
    assert.match(html, /id="review-panel-general"[^>]*>/);
    assert.match(html, /id="review-panel-skills"[^>]* hidden>/);
    await app.run("onInput")({ target: { name: "review-models", value: "my-reviewer" } });
    await click("review-tab", { tab: "skills" });
    html = app.node("#dialog").innerHTML;
    assert.match(html, /id="review-panel-general"[^>]* hidden>/);
    assert.match(html, /<legend>Review skills<\/legend>/);
    for (const name of NAMES) assert.match(html, new RegExp(`name="review-skill" value="${name}" checked`));
    assert.match(html, /Bundled with Self-Review: unmodified snapshot of <a href="https:\/\/github.com\/addyosmani\/agent-skills\/blob\/0.6.15\/skills\/code-review-and-quality\/SKILL.md"/);
    assert.match(html, /DietrichGebert\/ponytail v5.3.3<\/a> \(file commit abcdef1\)\. License: MIT/);
    assert.match(html, /Apache-2.0/);
    assert.doesNotMatch(html, /Refresh from host|Agent Finder|Install|review-skills-refresh/);
    assert.deepEqual(app.read("state.dialog.skillNames"), NAMES);
    assert.equal(dialog(app).models, "my-reviewer", "switching tabs keeps unsaved General choices");
    assert.equal(posts.length, 0, "opening settings never saves or starts work");
});

test("header rerenders preserve the open Settings menu and focused menu control", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture({ commentConcurrency: 3 });
    app.state.agentReviewAvailable = true;

    const focusEvents: string[] = [];
    const summary = Object.assign(new MockElement("SUMMARY"), { focus: () => focusEvents.push("summary") });
    const configure = Object.assign(new MockElement("BUTTON"), {
        dataset: { action: "configure" },
        focus: () => focusEvents.push("configure"),
    });
    const badge = Object.assign(new MockElement("BUTTON"), {
        dataset: { action: "configure-parallelism" },
        focus: () => focusEvents.push("badge"),
    });
    const menu = Object.assign(new MockElement("DETAILS"), { open: true });
    menu.contains = (node) => node === summary || node === configure;
    menu.querySelector = (selector) => selector === "summary" ? summary : selector === '[data-action="configure"]' ? configure : null;
    app.node("#top").querySelector = (selector) => selector === ".review-settings-menu" ? menu
        : selector === '[data-action="configure-parallelism"]' ? badge : null;

    app.document.activeElement = configure;
    app.run("renderTop()");
    assert.equal(menu.open, true, "an unrelated header update does not close Settings");
    assert.equal(focusEvents.at(-1), "configure", "the focused settings action remains usable");

    app.document.activeElement = summary;
    app.run("renderTop()");
    assert.equal(menu.open, true);
    assert.equal(focusEvents.at(-1), "summary", "focus on the Settings summary survives an update");

    app.document.activeElement = badge;
    app.run("renderTop()");
    assert.equal(focusEvents.at(-1), "badge", "focus on the Parallelism badge survives an update");
});

test("bundled skill loading failures keep unsaved choices and can be retried", async () => {
    let fail = true;
    const { app, posts, click } = await skillsApp(bundledCatalog(["ponytail-review"]), { fail: () => fail });
    await click("agent-review-configure");
    await settle();
    await app.run("onInput")({ target: { name: "review-models", value: "my-reviewer" } });
    assert.match(app.node("#dialog").innerHTML, /Host discovery failed.*data-action="review-skills-refresh"[^>]*>Retry/s);
    fail = false;
    await click("review-skills-refresh");
    assert.doesNotMatch(app.node("#dialog").innerHTML, /Host discovery failed|review-skills-refresh/);
    assert.deepEqual(app.read("state.dialog.skillNames"), ["ponytail-review"], "saved skill defaults preselect");
    assert.equal(dialog(app).models, "my-reviewer");
    assert.equal(posts.length, 0);
});

test("skill defaults require explicit opt-in; Save defaults never starts a review and choices reach one-click runs", async () => {
    const defaults = { models: ["model-a", "model-b"], focus: "review", intent: "", skipDialog: true };
    const { app, posts, click } = await skillsApp(bundledCatalog(), { defaults });
    await click("agent-review-configure");
    await settle();
    assert.equal(dialog(app).saveSkillDefaults, false);
    await app.run("onChange")({ target: { name: "review-skill", value: "code-simplification", checked: false } });
    await app.run("onChange")({ target: { name: "review-save-defaults", checked: false } });
    assert.match(app.node("#dialog").innerHTML, /data-action="agent-review-save-defaults" disabled/, "nothing to save without an opt-in");
    await app.run("onChange")({ target: { name: "review-skill-defaults", checked: true } });
    assert.doesNotMatch(app.node("#dialog").innerHTML, /data-action="agent-review-save-defaults" disabled/);
    await click("agent-review-save-defaults");
    assert.deepEqual(posts, [["/api/review-skills", { names: ["code-review-and-quality", "ponytail-review"], saveDefaults: true }]]);
    assert.equal(app.state.dialog, null);
    assert.match(app.node("#toast").textContent, /No review was started/);
    await click("agent-review");
    assert.equal(posts[1][0], "/api/agent-reviews");
    assert.deepEqual(capturedBody(posts, 1).skillNames, ["code-review-and-quality", "ponytail-review"]);
    assert.equal(capturedBody(posts, 1).useDefaults, true);
});

test("Apply for this review stores a per-review skill choice on a fresh profile without saving defaults or starting a review", async () => {
    const { app, posts, click } = await skillsApp(bundledCatalog());
    await click("agent-review-configure");
    await settle();
    let html = app.node("#dialog").innerHTML;
    assert.match(html, /data-action="agent-review-save-defaults" disabled/, "a fresh profile has nothing to save");
    assert.match(html, /data-action="agent-review-apply-skills">Apply for this review/);
    await app.run("onChange")({ target: { name: "review-skill", value: "code-simplification", checked: false } });
    await click("agent-review-apply-skills");
    assert.equal(posts.length, 0, "applying never saves defaults or starts a review");
    assert.equal(app.state.dialog, null);
    assert.deepEqual([...required(app.state.skillOverrides.get("r"))], ["code-review-and-quality", "ponytail-review"]);
    assert.match(app.node("#toast").textContent, /this review only.*no review was started/i);
    await click("agent-review");
    await settle();
    assert.deepEqual(app.read("state.dialog.skillNames"), ["code-review-and-quality", "ponytail-review"], "the run dialog reuses the applied choice");
    await click("agent-review-start");
    assert.deepEqual(posts.map(([url]) => url), ["/api/agent-reviews"]);
    assert.deepEqual(capturedBody(posts, 0).skillNames, ["code-review-and-quality", "ponytail-review"]);
});

test("Run review sends this review's skill opt-outs without saving skill defaults", async () => {
    const { app, posts, click } = await skillsApp(bundledCatalog());
    await click("agent-review");
    await settle();
    assert.match(app.node("#dialog").innerHTML, /<h2 id="dialog-title">Agentic review<\/h2>.*data-action="agent-review-start"/s, "the run dialog keeps its Run button");
    await app.run("onInput")({ target: { name: "review-models", value: "my-reviewer" } });
    for (const name of NAMES) await app.run("onChange")({ target: { name: "review-skill", value: name, checked: false } });
    await app.run("onChange")({ target: { name: "review-skill", value: "ponytail-review", checked: true } });
    await click("agent-review-start");
    assert.deepEqual(posts.map(([url]) => url), ["/api/agent-reviews"]);
    assert.deepEqual(capturedBody(posts, 0).skillNames, ["ponytail-review"]);
    assert.deepEqual(capturedBody(posts, 0).models, ["my-reviewer"]);
    assert.deepEqual([...required(app.state.skillOverrides.get("r"))], ["ponytail-review"]);
});

test("the page provides every container the scope and learning controls render into", async () => {
    const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
    for (const id of ["top", "banner", "layout", "side", "main", "ruler", "review-status-controls", "agent-activity-layer", "dialog", "toast"]) assert.match(html, new RegExp(`id="${id}"`), id);
    assert.ok(html.indexOf('id="review-status-controls"') < html.indexOf('id="review-status"'), "left footer controls must precede right-aligned refresh status");
});

test("settings and footer controls stay usable above file headers and within the footer", async () => {
    const css = await readFile(new URL("../dist/web/styles.css", import.meta.url), "utf8");
    const settingsMenu = required(css.match(/\.review-settings-options\s*\{([^}]*)\}/s))[1];
    const fileHeader = required(css.match(/\.file-head\s*\{([^}]*)\}/s))[1];
    const footerControls = required(css.match(/\.review-status-controls\s*\{([^}]*)\}/s))[1];
    const zIndex = (rule: string) => Number(required(rule.match(/z-index:\s*(\d+)/))[1]);
    assert.ok(zIndex(settingsMenu) > zIndex(fileHeader), "the settings menu must paint above sticky file headers");
    assert.match(footerControls, /max-height:\s*100%/);
    assert.match(footerControls, /overflow:\s*auto/);
});

test("agent review is opt-in and its dialog collects models, focus, and guidance with optional Addy skills", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.run("renderTop()");
    assert.doesNotMatch(app.node("#top").innerHTML, /data-action="agent-review"/);
    app.state.agentReviewAvailable = true;
    app.state.view = { type: "agent-comments" };
    app.run("renderTop(); renderMain()");
    assert.match(app.node("#top").innerHTML, /data-action="agent-review"[^>]*>Run agentic review/);
    assert.doesNotMatch(app.node("#main").innerHTML, /data-action="agent-review"/, "the top bar holds the only launcher");
    const click = clicker(app);
    await click("agent-review");
    const d = required(app.state.dialog);
    assert.equal(d.type, "agent-review");
    assert.equal(d.models, "", "no model is implicitly selected");
    assert.equal(d.intent, "");
    assert.equal(d.revisionId, "r1");
    assert.match(app.node("#dialog").innerHTML, /may consume credits/);
    assert.match(app.node("#dialog").innerHTML, /value="auto" selected>Apply all eligible findings/);
    await app.run("onChange")({ target: { name: "review-triage", value: "required" } });
    assert.equal(app.run<{ triageMode: string }>("agentReviewOptions(state.dialog)").triageMode, "required");
    assert.match(app.node("#dialog").innerHTML, /Read-only review; no triage or fixes/);
    assert.match(app.node("#dialog").innerHTML, /value="sessions" selected>Review sub-sessions: a root, one per model, and a consensus session/);
    assert.match(app.node("#dialog").innerHTML, /name="review-keep-sessions" checked/);
    await app.run("onChange")({ target: { name: "review-transport", value: "background" } });
    assert.equal(d.transport, "background");
    assert.doesNotMatch(app.node("#dialog").innerHTML, /review-keep-sessions/, "keeping sessions applies only to sub-session runs");
    assert.equal(app.run<{ keepSessions?: boolean }>("agentReviewOptions(state.dialog)").keepSessions, undefined);
    await app.run("onChange")({ target: { name: "review-transport", value: "sessions" } });
    assert.match(app.node("#dialog").innerHTML, /role="dialog".*aria-modal="true"/);
    assert.match(app.node("#dialog").innerHTML, /Goal, spec, or review guidance \(optional\)/);
    assert.match(app.node("#dialog").innerHTML, /Bundled review skills are unavailable in this build/);
    assert.doesNotMatch(app.node("#dialog").innerHTML, /review-skills-refresh|name="review-skill"/);
    assert.match(app.node("#dialog").innerHTML, /Missing evidence is reported, not treated as a pass/);
    app.run("onInput")({ target: { name: "review-models", value: "model-a, model-b" } });
    app.run("onInput")({ target: { name: "review-intent", value: "Check the documented retry boundary." } });
    await app.run("onChange")({ target: { name: "review-focus", value: "both" } });
    assert.equal(d.models, "model-a, model-b");
    assert.equal(d.focus, "both");
    assert.equal(d.intent, "Check the documented retry boundary.");
    await click("dialog-cancel");
    assert.equal(app.state.dialog, null);
    assert.equal(app.focused.at(-1), '[data-action="agent-review"]');
});

test("built-in reviewer suggestions prefill only without saved or previous choices and never skip the dialog", async () => {
    const posts: string[] = [];
    const app = await loadApp({ fetch: async (url: string) => { posts.push(url); return jsonResponse({}); } });
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSuggestedModels = SUGGESTED_REVIEWERS;
    const click = clicker(app);
    await click("agent-review");
    assert.equal(dialog(app).models, "mai-code-2, gpt-6.2-sol, gpt-6.2-astra");
    assert.equal(dialog(app).saveDefaults, false, "suggestions are not saved choices");
    assert.equal(dialog(app).skipDialog, false);
    assert.match(app.node("#dialog").innerHTML, /copilot-fusion to run Copilot Fusion in a child session/);
    assert.equal(posts.length, 0, "suggestions never start a review");
    await click("dialog-cancel");
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-last", state: "completed", focus: "simplify", models: ["model-last"], results: [] }] });
    await click("agent-review");
    assert.equal(dialog(app).models, "model-last", "the previous run wins over suggestions");
    await click("dialog-cancel");
    app.state.agentReviewSettings = { models: ["model-saved"], focus: "both", intent: "", skipDialog: false };
    await click("agent-review");
    assert.equal(dialog(app).models, "model-saved", "saved defaults win over the previous run");
    await click("dialog-cancel");
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-fusion", state: "running", focus: "both", revisionId: "r1", models: ["model-a", "copilot-fusion"], results: [] }] });
    const html = app.run("agentActivityPanelHtml(state.review.agentReviews)");
    assert.match(activityRow(html, "ar-fusion", "copilot-fusion")[1] ?? "", /^Awaiting result from the Copilot Fusion child session\./);
    assert.equal(activityRow(html, "ar-fusion", "model-a")[2], "Reviewing");
    assert.equal(posts.length, 0);
});

test("the prominent review action and agent-comment counts include findings, not human threads or replies", async () => {
    const app = await loadApp();
    const thread = (id: string, status: string, revisionId: string) => ({
        threadId: id, kind: "overview", status,
        agentReview: { runId: "ar-one", model: "model-a", revisionId, assessment: "unverified" },
        messages: [{ messageId: id, author: "agent", body: "Finding", createdAt: "2026-01-01" },
            { messageId: `${id}-reply`, author: "user", body: "Discuss", createdAt: "2026-01-01" }],
    });
    app.state.review = reviewFixture({ threads: [thread("one", "active", "r1"), thread("two", "resolved", "r0"),
        { threadId: "manual", kind: "overview", status: "active", messages: [{ author: "agent", body: "Reply to human feedback" }] }] });
    app.state.agentReviewAvailable = true;
    app.state.busy = false;
    app.state.settings = settingsFixture();
    app.run("renderTop(); renderSide()");
    const html = app.node("#top").innerHTML;
    assert.doesNotMatch(html, /review-lane|Agentic review|Manual Review/);
    assert.match(html, /aria-label="Change context".*Copilot idle.*Refresh/);
    assert.match(html, /data-action="agent-review"[^>]*>Run agentic review/);
    assert.match(html, /<summary[^>]*>Settings<\/summary>/);
    assert.match(html, /data-action="configure"[^>]*>Manual review settings.*data-action="agent-review-configure"[^>]*>Agent review settings/s);
    assert.match(html, /<span class="spacer"><\/span>.*data-action="agent-review".*review-settings-menu.*data-action="refresh"/s);
    assert.match(html, /change-context-heading.*Revision captured 2026.*r1 · 2 files.*<\/div><div class="change-context-details">/s);
    assert.doesNotMatch(html, /data-scope=/, "the scope toggle moved out of the header");
    assert.doesNotMatch(html, /Agent comments|agent-comment-count|data-view="agent-comments"/);
    assert.doesNotMatch(html, /Delivery:|Auto-save learned rules:/);
    app.run("renderLoadStatus()");
    assert.doesNotMatch(app.node("#review-status-controls").innerHTML, /Delivery:|Auto-save learned rules:/, "preferences live in Settings, not the status bar");
    const side = app.node("#side").innerHTML;
    const agentNav = required(side.match(/data-view="agent-comments"[^>]*>(.*?)<\/div>/)?.[1]);
    assert.match(agentNav, /<span class="name">Agent reviews<\/span>.*class="discussion-total"[^>]*>0\/2 discussions<\/span>/, "the total includes closed findings, not human threads or replies");
    assert.doesNotMatch(agentNav, /class="count"/, "unverified findings and discussion alone carry no work badge");
    assert.match(side, /Files \(\d+\)<\/div><div class="tree-scope">.*data-menu="comparison".*All changes.*data-menu="filter"/s);
    assert.doesNotMatch(app.run("overviewView()"), /agent-review-run|Review runs|<h2>Revisions/, "Overview omits agent review runs and the revisions list");
    assert.match(app.run("agentCommentsView()"), /<h3>Other agent comments<\/h3>.*data-thread-id="one".*<details class="agent-review-closed"[^>]*><summary>1 resolved or closed comment<\/summary>.*data-thread-id="two"/s,
        "findings whose run is no longer recorded still show, closed ones folded");
    assert.match(app.run("agentCommentsView()"), /^<h2>Agent reviews<\/h2>/);
    assert.doesNotMatch(app.run("agentCommentsView()"), /agent-review-launch|data-action="agent-review"/, "the header's button is the only launcher");
    assert.doesNotMatch(app.run("agentCommentsView()"), /Reply to human feedback/);
    await clicker(app)("nav", { view: "agent-comments" });
    assert.equal(required(app.state.view).type, "agent-comments");
    assert.match(app.node("#main").innerHTML, /<h2>Agent reviews<\/h2>.*<h3>Other agent comments<\/h3>/s);
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-running", state: "running", focus: "review", revisionId: "r1", models: ["model-a"], results: [] }] });
    app.run("renderTop()");
    assert.match(app.node("#top").innerHTML, /data-action="agent-activity-toggle"[^>]*>Agentic review running/);
    assert.doesNotMatch(app.node("#top").innerHTML, /data-action="agent-review"/, "a new review cannot start while one is active");
    assert.doesNotMatch(app.run("agentCommentsView()"), /agent-activity-toggle/, "the page has no second control for the running review");
    assert.match(app.run("agentCommentsView()"), /class="ar-pill"[^>]*>0\/0 discussions<\/span>/);
    assert.equal(app.run("currentAgentReviews().outstanding.size"), 0, "scope switches never carry another scope's counts");
});

test("active/total discussion counters retain history and share the same semantics across surfaces", async () => {
    const app = await loadApp();
    const path = "src/change.ts";
    const file = { path, status: "modified", additions: 1, deletions: 1, hunks: [] };
    app.state.snapshot = { files: [file] };
    const current = { runId: "current", revisionId: "r1", state: "completed", models: ["a"], results: [] };
    const finding = (id: string, runId: string, locationState: string, approved = false) => ({
        threadId: id, kind: "file", status: "active", location: { path, state: locationState }, messages: [],
        agentReview: { runId, revisionId: "r1", model: "a", category: "bug", severity: "required", assessment: "confirmed", evidence,
            ...(approved ? { approvalMessageId: "approval" } : {}) },
    });
    const pending = finding("accepted", "old", "outdated", true);
    app.state.review = reviewFixture({ currentRevisionId: "r2", agentReviews: [{ ...current, runId: "old" }, current],
        threads: [finding("superseded", "old", "current"), finding("lost-anchor", "current", "outdated"), pending,
            { kind: "overview", threadId: "question", status: "active", messages: [{ author: "agent", outcome: "needs-input" }] },
            { kind: "overview", threadId: "answered", status: "active", messages: [{ author: "agent", outcome: "answered" }] }] });
    const counts = () => {
        app.run("renderSide()");
        assert.doesNotMatch(app.node("#side").innerHTML, /class="count"/, "no separate badge repeats the active count");
        return [...app.node("#side").innerHTML.matchAll(/class="discussion-total"[^>]*>([^<]*)<\/span>/g)].map(m => m[1]);
    };
    assert.deepEqual(counts(), ["1/2 discussions", "1/3 discussions", "1/3 discussions", "1/3 discussions", "1/3 discussions"]);
    assert.match(app.node("#side").innerHTML, /title="1 active \/ 3 total discussions\./);
    app.run('state.fileFold.set("src/change.ts", true)');
    assert.match(app.run('folderView("src")'), /class="discussion-total"[^>]*>1\/3 discussions<\/span>/);
    app.state.review.threads[2]!.messages.push({ author: "agent", outcome: "changed", verification: "Regression passed." });
    app.state.review.threads[3]!.status = "resolved";
    assert.deepEqual(counts(), ["0/2 discussions", "0/3 discussions", "0/3 discussions", "0/3 discussions", "0/3 discussions"],
        "completion changes only the active count; replies do not increase the total");
    assert.match(app.run('folderView("src")'), /class="discussion-total"[^>]*>0\/3 discussions<\/span>/);
    assert.doesNotMatch(app.run('folderView("src")'), /class="count"/, "folded file headers share the sidebar semantics");
    app.state.review.threads[3]!.status = "active";
    assert.deepEqual(counts(), ["1/2 discussions", "0/3 discussions", "0/3 discussions", "0/3 discussions", "0/3 discussions"],
        "reopening the question restores active work without adding a discussion");
    assert.equal(app.state.review.threads.length, 5);
});

test("saved user choices prefill configuration and save-only never starts a review", async () => {
    const posts: CapturedPost[] = [];
    const defaults = { models: ["model-a"], focus: "both", intent: "Check contracts.", skipDialog: true };
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse(requestBody(opts).defaults);
        },
    });
    app.run("loadState = async () => {}");
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettingsAvailable = true;
    app.state.agentReviewSettings = defaults;
    await clicker(app)("agent-review-configure");
    assert.equal(dialog(app).models, "model-a");
    assert.equal(dialog(app).intent, "Check contracts.");
    assert.equal(dialog(app).skipDialog, true);
    assert.match(app.node("#dialog").innerHTML, /User defaults for all repositories/);
    await app.run("onChange")({ target: { name: "review-skip-dialog", checked: false } });
    await clicker(app)("agent-review-save-defaults");
    assert.deepEqual(posts, [["/api/agent-review-settings", { defaults: { ...defaults, skipDialog: false, triageMode: "off", transport: "sessions", keepSessions: true } }]]);
    assert.equal(app.state.dialog, null);
    assert.equal(required(app.state.agentReviewSettings).skipDialog, false);
    await clicker(app)("agent-review");
    assert.equal(dialog(app).type, "agent-review", "disabling one-click brings back the dialog");
    assert.equal(posts.length, 1, "opening configuration never launches work");
});

test("one-click run skips the dialog, uses the current revision, and guards repeated clicks", async () => {
    let finish: (() => void) | undefined;
    const posts: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url: string, opts?: { method?: string; body?: string }) => {
        posts.push([url, requestBody(opts)]);
        return new Promise((resolve) => { finish = () => resolve(jsonResponse({ state: "queued" })); });
    } });
    app.run("loadState = async () => {}");
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", intent: "", skipDialog: true };
    const first = clicker(app)("agent-review");
    await clicker(app)("agent-review");
    assert.equal(app.state.dialog, null);
    assert.equal(app.state.startingReview, true);
    assert.deepEqual(posts, [["/api/agent-reviews", { useDefaults: true, oneClick: true, revisionId: "r1" }]]);
    required(finish)();
    await first;
    assert.equal(app.state.startingReview, false);
});

test("legacy one-model defaults open the dialog instead of starting a review", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettings = { models: ["model-a"], focus: "both", skipDialog: true };
    await clicker(app)("agent-review");
    assert.equal(dialog(app).models, "model-a");
    assert.match(app.node("#dialog").innerHTML, /two to four model IDs/);
});

test("one-click run reloads defaults and requires the same scope and revision", async () => {
    const app = await loadApp();
    app.run("renderRuler = () => {};");
    app.run('loadState = async () => { state.agentReviewSettings = { models: ["updated-model"], focus: "review", skipDialog: false }; }');
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettings = { models: ["stale-model", "model-b"], focus: "both", skipDialog: true };
    await clicker(app)("agent-review");
    assert.equal(app.state.dialog?.type, "agent-review");
    assert.equal(dialog(app).models, "updated-model");
    assert.equal(app.state.startingReview, false);

    app.state.dialog = null;
    app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", skipDialog: true };
    app.run('loadState = async () => { state.review = { ...state.review, reviewId: "other-scope" }; }');
    await clicker(app)("agent-review");
    assert.equal(app.state.dialog, null);
    assert.equal(app.state.startingReview, false);
    assert.match(app.node("#toast").textContent, /scope or revision changed/);

    app.state.review = reviewFixture();
    app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", skipDialog: true };
    app.run('loadState = async () => { state.review = { ...state.review, currentRevisionId: "r2" }; }');
    await clicker(app)("agent-review");
    assert.equal(app.state.dialog, null);
    assert.equal(app.state.startingReview, false);
    assert.match(app.node("#toast").textContent, /scope or revision changed/);
});

test("saving defaults during a scope or revision change does not start an unconfirmed review", async () => {
    for (const change of [
        { reviewId: "other-scope", currentRevisionId: "other-r1" },
        { reviewId: "r", currentRevisionId: "r2" },
    ]) {
        let app: LoadedApp;
        const posts: CapturedPost[] = [];
        app = await loadApp({ fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            app.state.review = reviewFixture(change);
            return jsonResponse({ models: ["model-a"], focus: "both", intent: "", skipDialog: true });
        } });
        app.run("loadState = async () => {}");
        app.state.review = reviewFixture();
        app.state.agentReviewAvailable = true;
        app.state.agentReviewSettingsAvailable = true;
        app.run("openAgentReview()");
        dialog(app).models = "model-a";
        dialog(app).saveDefaults = true;
        await app.run("startAgentReview()");
        assert.deepEqual(posts.map(([url]) => url), ["/api/agent-review-settings"]);
        assert.match(required(dialog(app).error), /scope changed or revision is stale/);
        assert.equal(dialog(app).saving, false);
    }
});

test("saving user defaults remains available after the review scope or revision changes", async () => {
    for (const change of [
        { reviewId: "other-scope", currentRevisionId: "other-r1" },
        { reviewId: "r", currentRevisionId: "r2" },
    ]) {
        const posts: CapturedPost[] = [];
        const app = await loadApp({ fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse({ models: ["model-a"], focus: "both", intent: "", skipDialog: false });
        } });
        app.run("loadState = async () => {}");
        app.state.review = reviewFixture();
        app.state.agentReviewAvailable = true;
        app.state.agentReviewSettingsAvailable = true;
        app.run("openAgentReview()");
        dialog(app).models = "model-a";
        dialog(app).saveDefaults = true;
        app.state.review = reviewFixture(change);
        await app.run("startAgentReview(true)");
        assert.deepEqual(posts, [["/api/agent-review-settings", {
            defaults: { models: ["model-a"], focus: "review", intent: "", skipDialog: false, triageMode: "auto", transport: "sessions", keepSessions: true },
        }]]);
        assert.equal(app.state.dialog, null);
        assert.match(app.node("#toast").textContent, /User defaults saved\. No review was started/);
    }
});

test("one-click failures surface errors and release the button even if reloading state fails", async () => {
    for (const reloadFails of [false, true]) {
        const app = await loadApp({ fetch: async () => jsonResponse({ error: { message: "Review could not be queued" } }, 500) });
        app.run("renderRuler = () => {};");
        app.run(reloadFails
            ? 'window.loadCount = 0; loadState = async () => { window.loadCount++; if (window.loadCount > 1) throw new Error("State reload failed"); renderMain(); }'
            : "loadState = async () => { renderMain(); }");
        app.state.review = reviewFixture();
        app.state.view = { type: "agent-comments" };
        app.state.agentReviewAvailable = true;
        app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", skipDialog: true };
        if (reloadFails) {
            app.state.snapshot = { revisionId: "r1", files: [] };
            app.run('pinnedComposers.set("preserved-draft", { kind: "file", path: "src/a.ts", revisionId: "r1" })');
        }
        app.run("renderMain()");
        app.node("#main").scrollTop = 42;
        await clicker(app)("agent-review");
        assert.equal(app.state.startingReview, false);
        assert.equal(app.state.dialog, null);
        const reviews = app.node("#top").innerHTML;
        assert.match(reviews, /data-action="agent-review"[^>]*>Run agentic review/);
        assert.doesNotMatch(reviews, /data-action="agent-review"[^>]*disabled/);
        assert.equal(app.node("#main").scrollTop, 42, "redrawing the header preserves the current main-view scroll position");
        assert.equal(app.node("#toast").textContent, reloadFails ? "State reload failed" : "Review could not be queued");
        assert.match(app.node("#toast").className, /error/);
        if (reloadFails) assert.match(app.node("#main").innerHTML, /data-composer="preserved-draft"/, "pinned comment drafts remain visible after the failed reload");
    }
});

test("failed settings saves stay visible and never start a review", async () => {
    const posts: string[] = [];
    const app = await loadApp({ fetch: async (url: string) => {
        posts.push(url);
        return jsonResponse({ error: { message: "Disk is read-only" } }, 500);
    } });
    app.run("loadState = async () => {}");
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettingsAvailable = true;
    app.run("openAgentReview()");
    dialog(app).models = "model-a";
    dialog(app).saveDefaults = true;
    await app.run("startAgentReview()");
    assert.deepEqual(posts, ["/api/agent-review-settings"]);
    assert.match(app.node("#dialog").innerHTML, /role="alert">Disk is read-only/);
    assert.equal(dialog(app).saving, false);
});

test("an unreadable profile exposes its error instead of silently running different choices", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.state.agentReviewSettingsError = "Could not read agent review defaults: invalid JSON";
    await clicker(app)("agent-review");
    assert.match(app.node("#dialog").innerHTML, /role="alert">Could not read agent review defaults/);
    assert.equal(dialog(app).models, "");
});

test("agent review traps keyboard focus including guidance and the optional skill link while queuing", async () => {
    const app = await loadApp();
    app.state.dialog = { type: "agent-review", saving: false };
    const focus: string[] = [];
    const input = { focus: () => focus.push("models") };
    const guidance = { focus: () => focus.push("guidance") };
    const link = { focus: () => focus.push("skills") };
    const button = { focus: () => focus.push("run") };
    app.document.querySelectorAll = (selector: string) => {
        assert.match(selector, /#dialog textarea:not\(\[disabled\]\)/);
        assert.match(selector, /#dialog a\[href\]/);
        return dialog(app).saving ? [link] : [input, guidance, link, button];
    };
    let prevented = 0;
    const press = (shiftKey: boolean) => app.run("trapTab")({ shiftKey, preventDefault: () => prevented++ });
    app.document.activeElement = input;
    press(true);
    app.document.activeElement = button;
    press(false);
    app.document.activeElement = guidance;
    press(false);
    assert.deepEqual(focus, ["run", "models"]);
    assert.equal(prevented, 2);
    dialog(app).saving = true;
    app.document.activeElement = link;
    press(false);
    press(true);
    assert.deepEqual(focus, ["run", "models", "skills", "skills"]);
    assert.equal(prevented, 4);
});

test("agent review start sends selected models and pinned revision and preserves errors in the dialog", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            if (opts?.method === "POST") {
                posts.push([url, requestBody(opts)]);
                return jsonResponse({ error: { message: "Selected model unavailable" } }, 400);
            }
            return jsonResponse({ review: reviewFixture(), agentReviewAvailable: true });
        },
    });
    app.run("loadState = async () => {}");
    app.state.review = reviewFixture();
    app.state.agentReviewAvailable = true;
    app.run("openAgentReview()");
    dialog(app).models = "model-a, model-b";
    dialog(app).focus = "both";
    dialog(app).intent = "Use Addy's skills if installed.";
    await app.run("startAgentReview()");
    assert.deepEqual(posts, [["/api/agent-reviews", { models: ["model-a", "model-b"], focus: "both", intent: "Use Addy's skills if installed.", revisionId: "r1", triageMode: "auto", transport: "sessions", keepSessions: true }]]);
    assert.equal(dialog(app).saving, false);
    assert.match(app.node("#dialog").innerHTML, /role="alert">Selected model unavailable/);
    app.state.review.reviewId = "different-scope";
    await app.run("startAgentReview()");
    assert.equal(posts.length, 1, "an old dialog must not launch into the newly selected scope");
    assert.match(required(dialog(app).error), /scope changed/);
});

test("agent review results distinguish findings, assessments, limits, and missing or failed model outcomes", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({
        agentReviews: [{
            runId: "ar-one", state: "running", focus: "both", revisionId: "r0",
            intent: "<goal>",
            models: ["model-a", "<bad-model>", "model-c", "model-d"],
            results: [
                { model: "model-a", state: "completed", threadIds: [], summary: "<coverage>: spec unavailable; tests not run." },
                { model: "<bad-model>", state: "failed", error: "<failed>", threadIds: [] },
                { model: "model-d", state: "completed", threadIds: ["t1", "t2", "t3", "t4"] },
            ],
        }],
        threads: [["t1", "confirmed"], ["t2", "pre-existing"], ["t3", "rejected"], ["t4", undefined]].map(([threadId, assessment]) => ({
            threadId, kind: "overview", status: "active", messages: [],
            agentReview: { runId: "ar-one", model: "model-d", revisionId: "r0", category: "bug", severity: "required", ...(assessment ? { assessment } : {}) },
        })),
    });
    const panel = app.run("agentActivityPanelHtml(state.review.agentReviews)");
    const html = app.run("agentCommentsView()");
    const expected: Array<[string, string]> = [["model-a", "Completed · 0 published"], ["&lt;bad-model&gt;", "Failed (&lt;failed&gt;)"],
        ["model-c", "Reviewing"], ["model-d", "Completed · 4 published"]];
    for (const [model, status] of expected) {
        assert.equal(activityRow(panel, "ar-one", model)[2], status);
        assert.deepEqual(modelStatus(html, model), activityRow(panel, "ar-one", model), "the page row says what the panel says");
    }
    assert.match(html, /&lt;coverage&gt;: spec unavailable; tests not run/);
    assert.match(html, /Goal and guidance given to reviewers: &lt;goal&gt;/);
    assert.match(html, /No coverage or verification summary recorded/);
    assert.doesNotMatch(html, /No review has run on/);
    assert.match(html, /wait for its reviewers to finish before starting another/);
    assert.doesNotMatch(html, /<bad-model>|<failed>|<coverage>|<goal>/);
});

const activityRow = (html: string, runId: string, model: string) => html.match(new RegExp(`<li class="agent-activity-row" data-phase="(\\w+)" data-run="${runId}" data-model="${model}">`
    + `.*?<span class="agent-activity-status" title="([^"]*)">([^<]*)</span>`))?.slice(1) ?? [];
// The Agent reviews page: a model's status under its name, as [phase, detail, status], and its table cells.
const modelRow = (html: string, model: string) => html.match(new RegExp(`<tr class="[^"]*" data-model="${model}"><th scope="row">.*?</tr>`, "s"))?.[0] ?? "";
const modelStatus = (html: string, model: string) => modelRow(html, model)
    .match(/<small class="ar-model-status" data-phase="(\w+)" title="([^"]*)">([^<]*)<\/small>/)?.slice(1) ?? [];
const roleRow = (html: string, role: string) => html.match(new RegExp(`<tr class="ar-join" data-role="${role}">.*?</tr>`, "s"))?.[0] ?? "";
const totalRow = (html: string) => html.match(/<tr class="ar-total">.*?<\/tr>/s)?.[0] ?? "";
const rowCells = (row: string) => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)]
    .map((cell) => (cell[1] ?? "").replace(/<span class="ar-(?:bar|meter)".*$/s, "").replace(/<[^>]+>/g, "").trim());
const modelCells = (html: string, model: string) => rowCells(modelRow(html, model));

test("a direct reviewer is running until its report is ready; a failed run never implies a saved report", async () => {
    const app = await loadApp();
    const run = { runId: "ar-direct", state: "running", protocol: "consensus-v1", focus: "both", revisionId: "r1", createdAt: "2026-01-01T00:00:00Z",
        models: ["model-a", "model-b"], workers: { "model-a": "task-a", "model-b": "task-b" }, results: [] as unknown[], finishedAt: undefined as string | undefined };
    app.state.review = reviewFixture({ agentReviews: [run] });
    const page = () => app.run("agentCommentsView()");
    const row = (model: string) => {
        const status = activityRow(app.run("agentActivityPanelHtml(state.review.agentReviews)"), run.runId, model);
        assert.deepEqual(modelStatus(page(), model), status, "the page row says what the panel says");
        return status[2];
    };
    const time = (model: string) => modelCells(page(), model)[2];
    assert.equal(row("model-a"), "Running");
    assert.equal(time("model-a"), "—");
    run.results.push({ model: "model-a", state: "completed", candidates: [], threadIds: [], finishedAt: "2026-01-01T00:01:38Z" });
    assert.equal(row("model-a"), "Report ready · 0 findings · awaiting consensus");
    assert.equal(time("model-a"), "Report: 1m 38s");
    assert.equal(row("model-b"), "Running");
    assert.doesNotMatch(page(), /Duration:/);
    run.finishedAt = "2026-01-01T00:02:07Z";
    assert.match(page(), /Duration: 2m 7s/);
    delete (run as { workers?: unknown }).workers;
    assert.equal(time("model-a"), "Report: 1m 38s", "request-to-report includes queue time; it is not model execution time");
    run.finishedAt = undefined;
    run.state = "failed";
    run.results = [];
    assert.equal(modelStatus(page(), "model-a")[2], "No report saved");
    assert.match(page(), /class="ar-run-state" data-state="failed">Failed</);
});

test("failed and withdrawn history never looks pending, while an older live run still owns both launch buttons", async () => {
    const app = await loadApp();
    app.state.agentReviewAvailable = true;
    app.state.busy = true;
    app.state.settings = { ...settingsFixture(), commentConcurrency: 4 };
    const stopped = { runId: "stopped", state: "stopped", revisionId: "r0", focus: "both", models: ["a"], results: [], transportState: "withdrawn" };
    const direct = { runId: "direct", state: "failed", revisionId: "r0", focus: "both", models: ["b"], results: [], workers: { b: "task-b" } };
    app.state.review = reviewFixture({ currentRevisionId: "r1", agentReviews: [stopped, direct] });
    const top = () => { app.run("renderTop()"); return app.node("#top").innerHTML; };
    const page = () => app.run("agentCommentsView()");
    assert.match(top(), /Run agentic review/);
    assert.match(top(), /Last review failed · r0/);
    assert.doesNotMatch(top(), /0 queued · 0 running/);
    assert.doesNotMatch(page(), /No review has run on/);
    assert.match(page(), /<option value="direct" selected>r0 · Failed · 0\/0 discussions<\/option><option value="stopped">r0 · Stopped · 0\/0 discussions<\/option>/,
        "the newest run is shown first; older runs are picked from the list");
    assert.match(page(), /class="ar-run-state" data-state="failed">Failed<\/strong>/);
    app.run('agentRunState.runId = "stopped"');
    assert.equal(modelStatus(page(), "a")[2], "Not started");
    app.run('agentRunState.runId = "direct"');
    assert.equal(modelStatus(page(), "b")[2], "No report saved");
    assert.doesNotMatch(page(), /Not completed|may still be running/i);
    direct.state = "running";
    assert.match(top(), /Agentic review running/);
    assert.doesNotMatch(top(), /Last review failed/);
    assert.match(page(), /<strong class="ar-run-state" data-state="running">Running<\/strong>/);
    assert.equal(modelStatus(page(), "b")[2], "Running");
    assert.doesNotMatch(page(), /No agentic review is running/);
    direct.state = "stopping";
    assert.match(top(), /Stopping agentic review/);
    assert.match(page(), /data-state="stopping">Stopping…<\/strong>/);
    direct.state = "stopped";
    assert.match(top(), /Run agentic review/);
    assert.doesNotMatch(top(), /Last review failed/);
    assert.equal(modelStatus(page(), "b")[2], "Stopped");
});

test("a failed replacement keeps the last completed run's work in the picker and its closed findings last", async () => {
    const app = await loadApp();
    const run = { runId: "with-comments", state: "completed", revisionId: "r23", focus: "review", models: ["a"], results: [] };
    const finding = (threadId: string, status: string) => ({
        threadId, kind: "overview", status, messages: [], agentReview: { runId: run.runId, revisionId: "r23", severity: "required", assessment: "confirmed", evidence },
    });
    const threads = [finding("f1", "active"), finding("f2", "active"), finding("f3", "closed")];
    app.state.review = reviewFixture({ currentRevisionId: "r70", threads, agentReviews: [run, { ...run, runId: "newer", state: "failed" }] });
    const page = () => app.run("agentCommentsView()");
    const option = () => page().match(/<option value="with-comments"[^>]*>([^<]*)<\/option>/)?.[1];
    const pill = () => page().match(/<span class="ar-pill"[^>]*>([^<]*)<\/span>/)?.[1];
    assert.doesNotMatch(page(), /No review has run on/);
    assert.match(page(), /<option value="newer" selected>r23 · Failed · 0\/0 discussions<\/option>/, "the newest run is shown first without losing its actual result");
    assert.equal(option(), "r23 · Needs attention · 2/3 discussions", "an older run with outstanding findings stands out in the picker");
    app.run('agentRunState.runId = "with-comments"');
    assert.equal(pill(), "2/3 discussions");
    assert.match(page(), /data-value="f1".*data-value="f2".*data-value="f3"[^>]*>.*?<span class="ar-disposition"[^>]*>Closed<\/span>/s, "closed findings follow open ones");
    app.run('agentRunState.filter = "open"');
    assert.doesNotMatch(page(), /data-value="f3"/, "the Open filter hides closed findings");
    app.run('agentRunState.filter = "all"');
    threads[0]!.status = "resolved";
    assert.equal(pill(), "1/3 discussions");
    assert.equal(option(), "r23 · Needs attention · 1/3 discussions");
    threads[1]!.status = "closed";
    assert.equal(pill(), "0/3 discussions");
    assert.equal(option(), "r23 · Completed · 0/3 discussions", "closing findings retains the total");
    threads[0]!.status = "active";
    assert.equal(option(), "r23 · Needs attention · 1/3 discussions", "a reopened finding marks its run again");
    (threads[0]!.messages as unknown[]).push({ author: "agent", outcome: "changed", body: "Added the timeout.", verification: "Timeout regression passed." });
    const disposition = () => page().match(/data-value="f1".*?<span class="ar-disposition"[^>]*>([^<]*)<\/span>/s)?.[1];
    assert.equal(disposition(), "Fixed", "legacy open thread status does not add another completion step to a reported fix");
    assert.equal(pill(), "0/3 discussions", "legacy open thread status does not imply an outstanding fix");
    threads[0]!.status = "resolved";
    assert.equal(disposition(), "Fixed");
    assert.match(page(), />Addressed · 1</, "the Addressed filter counts reported outcomes");
});

test("the running button opens a panel listing each active run's models with their phase, without per-model elapsed time", async () => {
    const app = await loadApp();
    const createdAt = new Date(Date.now() - 72_000).toISOString();
    const reportedAt = new Date(Date.parse(createdAt) + 30_000).toISOString();
    const error = `<boom> ${"x".repeat(120)}`;
    app.state.busy = false;
    app.state.agentReviewAvailable = true;
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({ agentReviews: [
        { runId: "ar-old", state: "completed", focus: "simplify", revisionId: "r0", createdAt: "2026-01-01T00:00:00Z", models: ["model-old"],
            results: [{ model: "model-old", state: "completed", threadIds: ["t1", "t2"], finishedAt: "2026-01-01T00:01:12Z" }] },
        { runId: "ar-live", state: "running", protocol: "consensus-v1", focus: "correctness", revisionId: "r1", createdAt, models: ["model-a", "model-b", "<bad>", "copilot-fusion"],
            results: [
                { model: "model-a", state: "completed", threadIds: [], candidates: [{}, {}], finishedAt: reportedAt },
                { model: "<bad>", state: "failed", error, threadIds: [], finishedAt: reportedAt },
            ] },
    ] });
    app.run("renderTop()");
    const top = app.node("#top").innerHTML;
    const panel = app.node("#agent-activity-layer").innerHTML;
    assert.match(top, /<button class="primary agent-review-launch" data-action="agent-activity-toggle" aria-expanded="false" aria-controls="agent-activity-panel"[^>]*>Agentic review running<\/button>/);
    assert.doesNotMatch(top, /agent-activity-toggle busy|class="agent-activity"|Agentic review ·/, "there is no separate header pill");
    assert.doesNotMatch(top, /data-action="agent-review"/);
    assert.match(panel, /^<div id="agent-activity-panel" class="agent-activity-panel" role="dialog" aria-labelledby="agent-activity-title" tabindex="-1" hidden><div class="agent-activity-header"><h2 id="agent-activity-title">Agentic review activity<\/h2><button[^>]*data-action="agent-activity-close" aria-label="Close agentic review activity"/);
    assert.equal(app.node("#agent-activity-panel").hidden, true);
    assert.equal(panel.match(/class="agent-activity-section"/g)?.length, 1, "only the active run is listed");
    assert.doesNotMatch(panel, /ar-old|model-old|Finished|Clear/);
    assert.match(panel, new RegExp(`<h3 id="agent-activity-run-0">correctness · r1</h3><span class="muted">Active · 2 of 4 reported · <span data-elapsed-since="${createdAt}"`));
    const [reportedPhase, reportedTitle, reported] = activityRow(panel, "ar-live", "model-a");
    assert.equal(reportedPhase, "reported");
    assert.equal(reported, "Report ready · 2 findings · consensus blocked");
    assert.match(reportedTitle ?? "", /^Reported 2 candidate findings at .+\. Findings are published only after every model reports/);
    const [reviewingPhase, reviewingTitle, reviewing] = activityRow(panel, "ar-live", "model-b");
    assert.equal(reviewingPhase, "reviewing");
    assert.equal(reviewing, "Reviewing");
    assert.match(reviewingTitle ?? "", /Start times are recorded per run, not per model/);
    const [failedPhase, failedTitle, failed] = activityRow(panel, "ar-live", "&lt;bad&gt;");
    assert.equal(failedPhase, "failed");
    assert.match(failed, /^Failed \(&lt;boom&gt; x+…\)$/);
    assert.match(failedTitle ?? "", new RegExp(`^Failed at .+: &lt;boom&gt; ${"x".repeat(120)}$`), "the row keeps the full error in its title");
    assert.equal(activityRow(panel, "ar-live", "copilot-fusion")[0], "reviewing");
    assert.match(panel, /data-model="copilot-fusion">.*?<span class="mono">copilot-fusion<\/span><span class="muted"> \(child session\)<\/span>/);
    assert.equal(panel.match(/data-elapsed-since/g)?.length, 1, "only the run header shows a live age");

    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-q", state: "sending", focus: "both", revisionId: "r1", createdAt, models: ["model-a"], results: [] }] });
    app.run("renderTop()");
    assert.match(app.node("#agent-activity-layer").innerHTML, /<span class="muted">Active · queued · <span data-elapsed-since/);
    assert.equal(activityRow(app.node("#agent-activity-layer").innerHTML, "ar-q", "model-a")[2], "Queued");

    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-d", state: "running", protocol: "consensus-v1", focus: "both", revisionId: "r1", createdAt, models: ["model-a", "model-b"],
        results: ["model-a", "model-b"].map((model) => ({ model, state: "completed", threadIds: [], candidates: [{}], finishedAt: reportedAt })) }] });
    app.run("renderTop()");
    const discussing = app.node("#agent-activity-layer").innerHTML;
    assert.match(discussing, /Active · all 2 reported · discussing and voting · <span data-elapsed-since/);
    assert.equal(activityRow(discussing, "ar-d", "model-a")[2], "Report ready · 1 finding · awaiting consensus");
    assert.doesNotMatch(discussing, /data-phase="discussing"|Discussion and voting/, "no separate discussion row");

    const votes = ["model-a", "model-b"].map((model) => ({ model, decision: "agree" }));
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-done", state: "completed", protocol: "consensus-v1", focus: "both", revisionId: "r1", createdAt, models: ["model-a", "model-b"],
        consensus: [{ kind: "finding", sources: [{ model: "model-a", index: 0 }], votes }, { kind: "ponytail", sources: [{ model: "model-a", index: 1 }], votes },
            { kind: "finding", sources: [{ model: "model-a", index: 2 }], votes: [votes[0], { model: "model-b", decision: "disagree" }] }],
        results: [{ model: "model-a", state: "completed", threadIds: ["t1"] }, { model: "model-b", state: "completed", threadIds: [] }] }] });
    app.run("renderTop()");
    assert.equal(app.node("#agent-activity-layer").innerHTML, "", "a finished run is only on the Agent reviews page");
    assert.equal(modelCells(app.run("agentCommentsView()"), "model-b")[0], "0/0", "votes do not create useful findings");
});

test("the activity panel takes focus, closes on Escape, its close button or an outside click, and ticks the run age in place", async () => {
    const timers: Array<() => void> = [];
    const cleared: number[] = [];
    const app = await loadApp({ window: { setTimeout: (callback: () => void) => timers.push(callback) }, clearTimeout: (id: number) => cleared.push(id) });
    const createdAt = new Date(Date.now() - 65_000).toISOString();
    app.state.busy = false;
    app.state.agentReviewAvailable = true;
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-1", state: "running", focus: "both", revisionId: "r1", createdAt, models: ["model-a"], results: [] }] });
    const baseline = timers.length;
    app.run("renderTop()");
    assert.equal(timers.length, baseline, "no ticker while the panel is closed");
    const click = clicker(app);
    const toggle = '[data-action="agent-activity-toggle"]';
    const triggers = [app.node("#top .agent-review-launch")];
    const queryToggles = (selector: string) => selector === toggle ? triggers : [];
    app.document.querySelectorAll = queryToggles;
    await click("agent-activity-toggle");
    assert.equal(app.state.agentActivityOpen, true);
    assert.equal(app.focused.at(-1), "#agent-activity-panel");
    assert.ok(triggers.every((node) => Reflect.get(node, "ariaExpanded") === "true"));
    assert.equal(app.node("#agent-activity-panel").hidden, false);
    assert.equal(timers.length, baseline + 1);
    const label = { dataset: { elapsedSince: createdAt }, textContent: "" };
    app.document.querySelectorAll = () => [label];
    const header = app.node("#top").innerHTML;
    const layer = app.node("#agent-activity-layer");
    const panel = layer.innerHTML;
    required(timers[baseline])();
    assert.match(label.textContent, /^1m \d+s$/);
    assert.equal(app.node("#top").innerHTML, header, "ticking updates labels in place without re-rendering");
    assert.equal(layer.innerHTML, panel, "ticking leaves the panel markup alone");
    assert.equal(timers.length, baseline + 2, "the ticker keeps running while the panel is open");
    app.document.querySelectorAll = queryToggles;

    layer.innerHTML = "kept";
    app.run("renderTop()");
    assert.equal(layer.innerHTML, "kept", "a header re-render keeps the open panel while its rows are unchanged");
    assert.equal(app.node("#agent-activity-panel").hidden, false);
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-1", state: "running", focus: "both", revisionId: "r1", createdAt, models: ["model-a"],
        results: [{ model: "model-a", state: "completed", threadIds: ["t1"], finishedAt: createdAt }] }] });
    app.run("renderTop()");
    assert.match(layer.innerHTML, /data-phase="completed" data-run="ar-1" data-model="model-a"/, "a reported model rebuilds the rows");
    app.state.review = reviewFixture({ agentReviews: [{ runId: "ar-1", state: "running", focus: "both", revisionId: "r1", createdAt, models: ["model-a"], results: [] }] });
    app.run("renderTop()");

    const clearedBefore = cleared.length;
    app.run("onKeyDown")({ key: "Escape", target: new MockElement("BUTTON"), preventDefault() {} });
    assert.equal(app.state.agentActivityOpen, false);
    assert.equal(app.node("#agent-activity-panel").hidden, true);
    assert.ok(triggers.every((node) => Reflect.get(node, "ariaExpanded") === "false"));
    assert.equal(app.focused.at(-1), "#top .agent-review-launch");
    assert.deepEqual(cleared.slice(clearedBefore), [baseline + 2], "closing stops the ticker");

    await click("agent-activity-toggle");
    assert.equal(app.focused.at(-1), "#agent-activity-panel");
    await click("agent-activity-close");
    assert.equal(app.state.agentActivityOpen, false);
    assert.equal(app.focused.at(-1), "#top .agent-review-launch");

    await click("agent-activity-toggle");
    const focusCount = app.focused.length;
    const outside = new MockElement("DIV");
    outside.closest = () => null;
    await app.run("onClick")({ target: outside });
    assert.equal(app.state.agentActivityOpen, false);
    assert.equal(app.focused.length, focusCount, "an outside click leaves focus where the user clicked");
});

test("the panel closes when the last active run finishes, and the Agent reviews page keeps every run", async () => {
    const app = await loadApp();
    app.state.busy = false;
    app.state.agentReviewAvailable = true;
    app.state.settings = settingsFixture();
    const failed = { runId: "ar-0", state: "failed", focus: "both", revisionId: "r1", models: ["model-b"], results: [{ model: "model-b", state: "failed", error: "boom", threadIds: [] }] };
    const live = { runId: "ar-1", state: "running", protocol: "consensus-v1", focus: "both", revisionId: "r1", models: ["model-a"], results: [] as unknown[] };
    app.state.review = reviewFixture({ agentReviews: [failed, live] });
    app.run("renderTop()");
    assert.doesNotMatch(app.node("#agent-activity-layer").innerHTML, /ar-0/, "finished runs are not in the panel");
    const click = clicker(app);
    await click("agent-activity-toggle");
    assert.equal(app.state.agentActivityOpen, true);

    const panel = app.node("#agent-activity-panel");
    app.document.activeElement = panel;
    app.node("#agent-activity-layer").contains = (node) => node === panel;
    app.state.review = reviewFixture({ agentReviews: [failed, { ...live, state: "completed", results: [{ model: "model-a", state: "completed", threadIds: ["t1"] }] }] });
    app.run("renderTop()");
    assert.equal(app.state.agentActivityOpen, false);
    assert.equal(app.node("#agent-activity-layer").innerHTML, "");
    assert.match(app.node("#top").innerHTML, /data-action="agent-review"[^>]*>Run agentic review/);
    assert.equal(app.focused.at(-1), "#top .agent-review-launch", "focus moves to the Run button the running button became");
    assert.equal(modelCells(app.run("agentCommentsView()"), "model-a")[0], "—", "missing finding records are not usefulness ratings");
    app.run('agentRunState.runId = "ar-0"');
    assert.equal(modelStatus(app.run("agentCommentsView()"), "model-b")[2], "Failed (boom)", "the page keeps finished runs");
});

test("the Agent reviews page keeps live errors and report counts while usefulness waits for consensus", async () => {
    const app = await loadApp();
    const createdAt = new Date(Date.now() - 90_000).toISOString();
    const reportedAt = new Date(Date.parse(createdAt) + 45_000).toISOString();
    app.state.busy = false;
    app.state.agentReviewAvailable = true;
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({ agentReviews: [
        { runId: "ar-e", state: "partial", focus: "both", revisionId: "r1", createdAt, models: ["model-a", "model-d"], error: "Timed out.",
            results: [{ model: "model-a", state: "completed", threadIds: ["t1"], finishedAt: reportedAt }] },
        { runId: "ar-p", state: "running", protocol: "consensus-v1", focus: "both", revisionId: "r1", createdAt, models: ["model-a", "model-b", "model-c"],
            results: [
                { model: "model-a", state: "completed", threadIds: [], candidates: [{}], finishedAt: reportedAt, summary: "Covered." },
                { model: "model-b", state: "failed", error: "quota", threadIds: [], finishedAt: reportedAt },
            ] },
    ] });
    app.run("renderTop()");
    const top = app.node("#agent-activity-layer").innerHTML;
    const running = app.run("agentCommentsView()");
    app.run('agentRunState.runId = "ar-e"');
    const ended = app.run("agentCommentsView()");
    app.run('agentRunState.runId = "ar-p"');
    for (const model of ["model-a", "model-b", "model-c"]) {
        const panel = activityRow(top, "ar-p", model);
        assert.equal(panel.length, 3, `${model} is in the panel`);
        assert.deepEqual(modelStatus(running, model), panel, `${model} matches`);
    }
    assert.equal(modelCells(running, "model-a")[0], "—", "a proposed finding is not yet a useful published finding");
    assert.equal(activityRow(top, "ar-p", "model-a")[2], "Report ready · 1 finding · consensus blocked");
    assert.equal(activityRow(top, "ar-p", "model-b")[2], "Failed (quota)");
    assert.equal(activityRow(top, "ar-p", "model-c")[2], "Reviewing");
    assert.equal(activityRow(top, "ar-e", "model-a").length, 0, "a partial run is not active, so only the page lists it");
    assert.equal(modelStatus(ended, "model-a")[2], "Completed · 1 published");
    assert.equal(modelStatus(ended, "model-d")[2], "No report saved");
    assert.match(running, /data-action="agent-review-stop"[^>]*>Stop review.*model-a · Coverage & verification/s, "Stop review and coverage details remain");
    assert.match(ended, /<p class="err">Timed out\.<\/p>/);

    const runs = app.state.review.agentReviews;
    assert.ok(Array.isArray(runs));
    const stoppingRun = runs.find((run: { runId: string; state: string }) => run.runId === "ar-p");
    if (stoppingRun) stoppingRun.state = "stopping";
    app.run("renderTop()");
    const stopping = app.run("agentCommentsView()");
    assert.match(stopping, /Stopping…/);
    assert.match(stopping, /Retry stop request/);
    assert.match(app.node("#top").innerHTML, /Stopping agentic review…/);
});

test("a completed run heads its summary with counts, severities, AI credits and duration, then groups findings by severity", async () => {
    const app = await loadApp();
    const finding = (threadId: string, severity: string, status: string, usefulness?: string, category = "bug") => ({
        threadId, kind: "line", status, messages: [{ messageId: threadId, author: "agent", body: "Finding", createdAt: "2026-01-01" }],
        agentReview: { runId: "ar-quality", model: "model-a", revisionId: "r1", assessment: "confirmed", severity, category, usefulness, criticality: "high", evidence },
    });
    app.state.review = reviewFixture({
        threads: [
            finding("required-fixed", "required", "resolved", "useful"),
            finding("required-open", "required", "active", "not-useful"),
            finding("optional-open", "optional", "active", undefined, "simplification"),
        ],
        agentReviews: [{
            runId: "ar-quality", state: "completed", focus: "both", revisionId: "r1",
            createdAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:02:06Z",
            models: ["model-a"], reviewerUsage: { "model-a": { totalNanoAiu: 875_000_000, status: "complete" } },
            results: [{ model: "model-a", state: "completed", threadIds: ["required-fixed", "required-open", "optional-open"], finishedAt: "2026-01-01T00:01:00Z", summary: "Inspected." }],
        }],
    });
    const html = app.run("agentCommentsView()");
    const findingsHtml = app.run("state.review.threads.map((thread) => threadHtml(thread)).join('')");
    const head = required(html.match(/<section class="ar-dense-head"[^>]*>(.*?)<\/section>/s)?.[1]);
    assert.match(head, /Needs attention.*1\/3 discussions.*2 Required.*Total AI credits: 0\.875.*Duration: 2m 6s/s, "AI credits come before the duration, which goes last");
    assert.doesNotMatch(head, /Bugs: |Simplifications: /, "the summary does not break findings down by category");
    assert.match(head, /class="ar-critcounts"[^>]*>Criticality: <span data-criticality="high">3 High<\/span><\/span>/, "the summary breaks findings down by criticality");
    assert.equal(html.match(/<button type="button" class="ar-issue[^>]*>.*?<\/button>/gs)?.filter((row) => /data-criticality="high"[^>]*>Criticality: High</.test(row)).length, 3,
        "each finding row shows its criticality");
    assert.doesNotMatch(html, /Quality:|Revision:/, "the Useful column and the run picker replace the quality and revision labels");
    const table = required(html.match(/<section class="ar-dense-models"[\s\S]*?<\/table>/)?.[0]);
    const headings = [...required(table.match(/<thead>(.*?)<\/thead>/s)?.[1]).matchAll(/<th[^>]*>(.*?)<\/th>/g)].map(match => match[1]);
    assert.deepEqual(headings, ["Model", "Useful", "Simplifications", "Time", "AI credits"]);
    assert.equal(modelCells(html, "model-a").length, 4);
    assert.equal(modelCells(html, "model-a")[3], "0.875");
    assert.doesNotMatch(table, /ar-opt|>Proposed<|>Kept<|Only this|>Simpl\.</);
    assert.match(html, /<h3 title="[^"]*">Required · 2<\/h3>.*<h3 title="[^"]*">Optional · 1<\/h3>/s);
    assert.doesNotMatch(html, /class="ar-severity"/, "the group heading already says Required or Optional; findings do not repeat it");
    assert.match(html, /<summary>Review setup · Bugs \+ simplifications<\/summary>/);
    assert.match(findingsHtml, /data-action="rate-finding" data-thread="required-fixed" data-usefulness="useful" aria-pressed="true"/);
    assert.match(findingsHtml, /data-action="rate-finding" data-thread="required-open" data-usefulness="not-useful" aria-pressed="true"/);
    const auditOf = (html: string) => {
        const start = html.indexOf('<details class="ar-audit"');
        assert.ok(start > 0);
        return html.slice(start, html.indexOf("</details>", start));
    };
    const detailOf = (html: string) => {
        const detail = html.slice(html.indexOf('<section class="ar-detail"'));
        return detail.slice(0, detail.indexOf('<div class="composer"'));
    };
    app.run('agentRunState.selected = "required-fixed"');
    assert.match(detailOf(app.run<string>("agentCommentsView()")), /^<section class="ar-detail"[^>]*><section class="ar-code">/,
        "a one-sentence finding is fully shown by its row title, so the detail has no Problem section");
    app.run('state.review.threads.find((t) => t.threadId === "required-fixed").messages[0].body = "Timeouts are never retried. A TimeoutError is not a TypeError."');
    const expanded = app.run<string>("agentCommentsView()");
    assert.match(expanded, /<strong class="ar-issue-title">Timeouts are never retried\.<\/strong>/);
    const detail = detailOf(expanded);
    assert.match(detail, /^<section class="ar-detail"[^>]*><section><h4>Problem<\/h4><div class="md"><p>A TimeoutError is not a TypeError\.<\/p>/,
        "the detail starts with the rest of the problem; the row above shows the tags, status, title and location");
    assert.doesNotMatch(detail, /class="ar-tags"|class="ar-disposition"|<h3|<select|>Close<|Timeouts are never retried/,
        "the detail repeats no row information and offers no second status or Close button");
    const withBody = (body: string) => {
        app.run(`state.review.threads.find((t) => t.threadId === "required-fixed").messages[0].body = ${JSON.stringify(body)}`);
        return app.run<string>("agentCommentsView()");
    };
    assert.match(withBody("`AbortSignal.timeout` rejects with a `TimeoutError`, not a ` TypeError. Retry it."),
        /<strong class="ar-issue-title"><code>AbortSignal\.timeout<\/code> rejects with a <code>TimeoutError<\/code>, not a ` TypeError\.<\/strong>/,
        "the title, the only copy of the first sentence, keeps its code spans and an unmatched backtick");
    const linked = withBody("Clamp past dates per [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110). Fall back to backoff.");
    assert.match(linked, /<strong class="ar-issue-title">Clamp past dates per RFC 9110\.<\/strong>/, "a row button shows a link's label, not its Markdown");
    assert.match(detailOf(linked), /<h4>Problem<\/h4><div class="md"><p>Clamp past dates per <a [^>]*href="https:\/\/www\.rfc-editor\.org\/rfc\/rfc9110"[^>]*>RFC 9110<\/a>\. Fall back to backoff\.<\/p>/,
        "when the title drops a link, Problem keeps the whole body so the link stays clickable");
    const bracketed = withBody("Calls `handlers[key](input)` without a guard. Check membership first.");
    assert.match(bracketed, /<strong class="ar-issue-title">Calls <code>handlers\[key\]\(input\)<\/code> without a guard\.<\/strong>/,
        "a code span that looks like a link stays code");
    assert.match(detailOf(bracketed), /<h4>Problem<\/h4><div class="md"><p>Check membership first\.<\/p>/);
    assert.match(withBody("Use `a. b` here. Then more."), /<strong class="ar-issue-title">Use <code>a\. b<\/code> here\.<\/strong>/,
        "a sentence ends outside code spans only");
    const nested = withBody("Bounds-check [array[i]](https://example.test/arrays) before reading. Otherwise it throws.");
    assert.match(nested, /<strong class="ar-issue-title">Bounds-check array\[i\] before reading\.<\/strong>/, "a label may hold brackets");
    assert.match(detailOf(nested), /<h4>Problem<\/h4><div class="md"><p>Bounds-check <a [^>]*href="https:\/\/example\.test\/arrays"[^>]*>array\[i\]<\/a> before reading\. Otherwise it throws\.<\/p>/);
    const dotted = withBody("See [e.g. retry policy](https://example.test/policy) before retrying. Rest.");
    assert.match(dotted, /<strong class="ar-issue-title">See e\.g\. retry policy before retrying\.<\/strong>/, "a sentence ends outside link labels only");
    assert.match(detailOf(dotted), /<h4>Problem<\/h4><div class="md"><p>See <a [^>]*href="https:\/\/example\.test\/policy"[^>]*>e\.g\. retry policy<\/a> before retrying\. Rest\.<\/p>/);
    const bold = withBody("**Never retry. Retrying duplicates the write.** Use a timeout.");
    assert.match(bold, /<strong class="ar-issue-title"><strong>Never retry\. Retrying duplicates the write\.<\/strong><\/strong>/,
        "a sentence ends outside bold spans only, so the title keeps both delimiters");
    assert.match(detailOf(bold), /<h4>Problem<\/h4><div class="md"><p>Use a timeout\.<\/p>/);
    const fenced = withBody("```ts\nfetch(url);\n```\nThis never times out.");
    assert.match(detailOf(fenced), /<h4>Problem<\/h4><div class="md"><pre><code>fetch\(url\);<\/code><\/pre><p>This never times out\.<\/p>/,
        "a body that opens with a code fence keeps the fence in Problem, so the code and explanation render as written");
    assert.match(withBody("#123 regressed when retrying. Restore the guard."), /<strong class="ar-issue-title">#123 regressed when retrying\.<\/strong>/,
        "the title keeps a leading # that the renderer does not read as a heading");
    assert.match(withBody("## Unbounded retry\nAdd a limit."), /<strong class="ar-issue-title">Unbounded retry<\/strong>/,
        "the title drops a heading's marker");
    withBody("Timeouts are never retried. A TimeoutError is not a TypeError.");
    assert.doesNotMatch(auditOf(expanded), /data-criticality=/, "a rated finding's criticality is on its row, not repeated in evidence");
    app.run('delete state.review.threads.find((t) => t.threadId === "required-fixed").agentReview.criticality');
    const unrated = app.run<string>("agentCommentsView()");
    assert.match(unrated, /Criticality: <span data-criticality="high">2 High<\/span> · <span data-criticality="unrated">1 not rated<\/span>/);
    assert.match(auditOf(unrated), /data-criticality="unrated"[^>]*>Criticality: Not rated/, "an unrated finding explains the missing rating in evidence");
});

test("the review log summarizes decisions, explains dropped issues with every vote, and folds the review setup", async () => {
    const app = await loadApp();
    const finding = (threadId: string, decision?: string) => ({
        threadId, kind: "line", status: "active", messages: [{ messageId: threadId, author: "agent", body: "Finding", createdAt: "2026-01-01" }],
        agentReview: { runId: "ar-card", model: "a", revisionId: "r1", assessment: "confirmed", severity: "required", category: "bug", ...(decision ? { triage: { decision } } : {}) },
    });
    const candidate = {
        anchor: { path: "src/<x>.ts", startLine: 12 },
        messages: [{ body: `Stop can leave <reviewers> running.\n\nLonger evidence that the card omits.` }],
    };
    const vote = (model: string, decision: string, rationale: string) => ({ model, decision, discussion: "", rationale });
    const run = {
        runId: "ar-card", state: "completed", focus: "review", revisionId: "r1", transport: "sessions",
        createdAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:05:00Z", models: ["a", "b"],
        intent: "Fixes #89: Stop must leave no <reviewer> running.", skills: [{ name: "code-review", release: "v1.2" }, { name: "plain" }],
        triage: { state: "completed" },
        consensus: [
            { kind: "finding", sources: [{ model: "a", index: 0 }], votes: [vote("a", "agree", "Saw it."), vote("b", "agree", "Same.")] },
            { kind: "finding", sources: [{ model: "b", index: 0 }, { model: "a", index: 1 }], votes: [vote("a", "uncertain", "Could not <confirm>."), vote("b", "disagree", "Guarded.")] },
            { kind: "simplification", sources: [{ model: "b", index: 1 }], votes: [vote("a", "disagree", "Not simpler.")] },
        ],
        results: [
            { model: "a", state: "completed", threadIds: ["t-fix", "t-skip"], candidates: [{ threadId: "t-fix" }, {}], finishedAt: "2026-01-01T00:02:00Z" },
            { model: "b", state: "completed", threadIds: ["t-ask", "t-open"], candidates: [candidate, {}], finishedAt: "2026-01-01T00:03:00Z" },
        ],
    };
    app.state.review = reviewFixture({ agentReviews: [run], threads: [finding("t-fix", "fix"), finding("t-skip", "skip"), finding("t-ask", "ask"), finding("t-open")] });
    const html = app.run("agentCommentsView()");
    assert.match(html, /<p class="review-summary agent-review-decisions" title="[^"]+">Decisions:/);
    assert.match(html, /<summary>Not published · 1 finding<\/summary>/, "only finding groups belong in the unpublished finding count");
    assert.match(html, /<p class="ar-path">src\/&lt;x&gt;\.ts:12<\/p>/);
    assert.match(html, /Proposed by <span class="ar-chip"[^>]*>b<\/span> <span class="ar-chip"[^>]*>a<\/span>/);
    assert.match(html, /Stop can leave &lt;reviewers&gt; running/);
    assert.match(html, /Longer evidence/, "the expanded candidate retains the full report");
    assert.match(html, /<strong>a · unsure<\/strong> Could not &lt;confirm&gt;\.<\/p><p><strong>b · rejected<\/strong> Guarded\./);
    assert.match(html, /<summary>Review setup · Bugs<\/summary><p class="review-summary">Goal and guidance given to reviewers: Fixes #89: Stop must leave no &lt;reviewer&gt; running\.<\/p>/);
    assert.match(html, /Review skills: <span title="Bundled release v1\.2">code-review<\/span>, <span title="Bundled with Self-Review">plain<\/span>/);
    assert.doesNotMatch(html, /<reviewers>|<confirm>|<x>/, "reports and votes must be escaped");

    app.state.review = reviewFixture({ agentReviews: [{ ...run, triage: { state: "discussing" }, consensus: [], intent: undefined, skills: [] }] });
    const pending = app.run("agentCommentsView()");
    assert.match(pending, /<p class="review-summary">The consensus sub-session is deciding what to fix\.<\/p>/);
    assert.doesNotMatch(pending, /Not published ·/);
    assert.match(pending, /No goal, guidance, or review skills were supplied\./);
    app.state.review = reviewFixture({ agentReviews: [{ ...run, transport: undefined, triage: { state: "failed", error: "<boom>" } }] });
    assert.match(app.run("agentCommentsView()"), /<p class="err">The child session could not decide what to fix: &lt;boom&gt;<\/p>/);
});

test("reviewer totals distinguish zero, partial billing and historical runs with no usable amounts", async () => {
    const app = await loadApp();
    const cost = (a: unknown, b: unknown) => {
        app.state.review = reviewFixture({ agentReviews: [{ runId: "cost", state: "completed", models: ["a", "b"], results: [], reviewerUsage: { a, b } }] });
        return app.run("agentCommentsView()");
    };
    const complete = (totalNanoAiu: number) => ({ status: "complete", totalNanoAiu });
    assert.match(cost(complete(0), complete(0)), /Total AI credits: 0/);
    assert.match(cost(complete(125_000_000), complete(875_000_000)), /Total AI credits: 1/);
    assert.match(cost({ ...complete(125_000_000), status: "partial" }, undefined), /AI credits subtotal \(partial\): 0.125/);
    assert.match(cost(undefined, { status: "unavailable" }), /Cost unavailable/);
});

test("sub-session runs total the root, reviewer, and consensus sessions and show each role", async () => {
    const app = await loadApp();
    const complete = (totalNanoAiu: number) => ({ status: "complete", totalNanoAiu });
    const run = {
        runId: "ar-sessions", state: "completed", focus: "review", revisionId: "r1", transport: "sessions",
        createdAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:05:00Z", models: ["a", "b"],
        sessions: { root: "root-1", reviewers: { a: "rev-a", b: "rev-b" }, consensus: "con-1" },
        reviewerUsage: { a: complete(100_000_000), b: complete(200_000_000) },
        sessionUsage: {
            "root-1": { role: "root", ...complete(50_000_000) }, "rev-a": { role: "reviewer", model: "a", ...complete(100_000_000) },
            "rev-b": { role: "reviewer", model: "b", ...complete(200_000_000) }, "con-1": { role: "consensus", ...complete(150_000_000) },
        },
        results: [
            { model: "a", state: "completed", threadIds: [], finishedAt: "2026-01-01T00:02:00Z" },
            { model: "b", state: "completed", threadIds: [], finishedAt: "2026-01-01T00:03:00Z" },
        ],
    };
    assert.equal(app.run(`isAgentReviewRun(${JSON.stringify(run)})`), true);
    app.state.review = reviewFixture({ agentReviews: [run] });
    assert.match(app.run("agentCommentsView()"), /Total AI credits: 0\.5/, "root + reviewers + consensus");
    const missingConsensus = { ...run, sessionUsage: { ...run.sessionUsage, "con-1": { role: "consensus", status: "unavailable" } } };
    app.state.review = reviewFixture({ agentReviews: [missingConsensus] });
    assert.match(app.run("agentCommentsView()"), /AI credits subtotal \(partial\): 0\.35/);
    app.state.review = reviewFixture({ agentReviews: [run] });
    const html = app.run("agentCommentsView()");
    assert.deepEqual(rowCells(roleRow(html, "root")), ["Starts the sub-sessions and records results", "—", "0.05"]);
    assert.deepEqual(rowCells(roleRow(html, "consensus")), ["No consensus record saved", "—", "0.15"]);
    assert.match(roleRow(html, "root"), /<td colspan="2" class="ar-note">/);
    assert.match(roleRow(html, "consensus"), /<td colspan="2" class="ar-note">/);
    assert.equal(modelCells(html, "a")[3], "0.1");
    const active = { ...run, state: "running", sessions: { root: "root-1", reviewers: { a: "rev-a" } }, results: [], sessionUsage: {}, reviewerUsage: {} };
    assert.equal(app.run(`agentRunSummary(${JSON.stringify(active)})`), "Active · 0 of 2 reported");
    assert.equal(app.run<{ status: string }>(`modelActivity(${JSON.stringify(active)}, "a")`).status, "Reviewing");
    assert.equal(app.run<{ status: string }>(`modelActivity(${JSON.stringify(active)}, "b")`).status, "Starting");
    assert.equal(app.run(`agentRunSummary(${JSON.stringify({ ...active, sessions: { reviewers: {} } })})`), "Active · starting the root sub-session");
    const timed = { ...run, launches: { "reviewer:a": { startedAt: "2026-01-01T00:00:30Z" } } };
    assert.equal(app.run<{ time: string }>(`reviewerTime(${JSON.stringify(timed)}, "a")`).time, "1m 30s", "from starting the reviewer's sub-session to its report");
    assert.equal(app.run(`reviewerTime(${JSON.stringify(timed)}, "b")`), null, "an unrecorded start is not timed from the run start");
    const logged = {
        ...timed,
        sessionUsage: {
            ...run.sessionUsage,
            "root-1": { ...run.sessionUsage["root-1"], requestMs: [20_000, 25_000] },
            "rev-a": { ...run.sessionUsage["rev-a"], requestMs: [150_000, 20_000, 10_000] },
            "con-1": { ...run.sessionUsage["con-1"], requestMs: [60_000] },
        },
    };
    assert.equal(app.run(`isAgentReviewRun(${JSON.stringify(logged)})`), true);
    assert.deepEqual({ ...app.run<object>(`reviewerTime(${JSON.stringify(logged)}, "a")`) }, {
        time: "3m 0s", title: "Working time in this reviewer's sub-session: review 2m 30s · discussion and voting 30s. Idle time is not counted.",
    }, "the logged working time wins over launch-to-report time");
    app.state.review = reviewFixture({ agentReviews: [logged] });
    const loggedHtml = app.run("agentCommentsView()");
    assert.equal(rowCells(roleRow(loggedHtml, "root"))[1], "45s");
    assert.equal(rowCells(roleRow(loggedHtml, "consensus"))[1], "1m 0s");
    assert.match(modelRow(loggedHtml, "a"), /title="Review 2m 30s · discussion and voting 30s\. Idle time is not counted\.">3m 0s</);
    const activeLogged = { ...logged, state: "running", finishedAt: undefined };
    app.state.review = reviewFixture({ agentReviews: [activeLogged] });
    const activeHtml = app.run("agentCommentsView()");
    assert.equal(rowCells(roleRow(activeHtml, "root"))[1], "—", "coordinator times wait for the run to end");
    assert.equal(rowCells(roleRow(activeHtml, "root"))[2], "0.05", "coordinator AI credits show while the run is active");
    assert.match(modelRow(activeHtml, "a"), /title="Review 2m 30s · discussion and voting 30s so far\. Idle time is not counted\.">3m 0s</);
    assert.match(app.run<{ title: string }>(`reviewerTime(${JSON.stringify(activeLogged)}, "a")`).title, /sub-session so far:/);
    assert.equal(app.run(`isAgentReviewRun(${JSON.stringify({ ...logged, sessionUsage: { "rev-a": { role: "reviewer", status: "complete", requestMs: [-1] } } })})`), false);
    const stopping = { ...active, state: "stopping" };
    assert.equal(app.run(`agentRunSummary(${JSON.stringify(stopping)})`), "Stopping · waiting for the review sub-sessions to stop");
    assert.equal(app.run<{ status: string }>(`sessionRoleActivity(${JSON.stringify(stopping)}, "root")`).status, "Stopping…");
    assert.equal(app.run<{ status: string }>(`sessionRoleActivity(${JSON.stringify(stopping)}, "consensus")`).status, "Not started");
    assert.equal(app.run<{ status: string }>(`sessionRoleActivity(${JSON.stringify({ ...stopping, sessions: { ...stopping.sessions, consensus: "con-1" } })}, "consensus")`).status, "Stopping…");
    assert.equal(app.run(`isAgentReviewRun(${JSON.stringify({ ...run, sessionUsage: { x: { role: "main", status: "complete" } } })})`), false);
});

test("usefulness counts each finding once, human votes override child assessments and questions stay unrated", async () => {
    const app = await loadApp();
    const findings = [
        { agentReview: { triage: { decision: "skip" }, usefulness: "useful" } },
        { agentReview: { triage: { decision: "fix" } } },
        { agentReview: { triage: { decision: "ask" } } },
        { agentReview: { triage: { decision: "fix" }, usefulness: "not-useful" } },
    ];
    app.state.review = reviewFixture({
        threads: findings.map((f, index) => ({
            ...f, threadId: `q-${index}`, kind: "line", status: "active",
            messages: [{ messageId: `q-${index}`, author: "agent", body: "Finding", createdAt: "2026-01-01" }],
            agentReview: { ...f.agentReview, runId: "q", model: "m", revisionId: "r1", severity: "required", category: "bug" },
        })),
        agentReviews: [{ runId: "q", state: "completed", models: ["m"], results: [], triage: { state: "completed" } }],
    });
    const html = app.run("agentCommentsView()");
    assert.match(modelRow(html, "m"), /title="2 useful · 1 not useful · 1 not rated, of 4 published/);
    assert.equal(modelCells(html, "m")[0], "2/4");
    assert.equal(rowCells(totalRow(html))[0], "2/4");
    assert.match(html, /Ratings: 2 human ratings · 1 agent assessment · 1 unrated\./);
    assert.doesNotMatch(html, /Quality:/);
});

test("usefulness never substitutes reviewer agreement for ratings", async () => {
    const app = await loadApp();
    const models = ["model-a", "model-b"];
    const finding = (threadId: string, usefulness?: string) => ({
        threadId, kind: "line", status: "active", messages: [{ messageId: threadId, author: "agent", body: "Finding", createdAt: "2026-01-01" }],
        agentReview: { runId: "ar-agreed", model: "model-a", revisionId: "r1", assessment: "confirmed", severity: "required", category: "issue", usefulness },
    });
    const vote = (model: string, severity: string, decision = "agree") => ({ model, decision, severity, discussion: "Discussed.", rationale: "Reviewed." });
    const group = (severities: [string, string], decision = "agree") => ({
        kind: "finding", sources: [{ model: "model-a", index: 0 }],
        votes: [vote("model-a", severities[0]), vote("model-b", severities[1], decision)],
    });
    const run = (runId: string, state: string, extra: Record<string, unknown>) => ({
        runId, state, focus: "both", revisionId: "r1", models, createdAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:01:00Z",
        results: models.map((model) => ({ model, state: "completed", threadIds: [], summary: "Inspected." })), ...extra,
    });
    const threads = (rated: boolean) => ["one", "two", "three"].map((threadId) => finding(threadId, rated ? (threadId === "three" ? "not-useful" : "useful") : undefined));
    const runs = [
        run("ar-agreed", "completed", { protocol: "consensus-v1", consensus: [
            group(["required", "required"]), group(["required", "optional"]), group(["optional", "optional"]), group(["required", "required"], "disagree"),
        ] }),
        run("ar-empty", "completed", { protocol: "consensus-v1", consensus: [] }),
        run("ar-old", "completed", {}),
        run("ar-running", "running", { protocol: "consensus-v1", finishedAt: undefined }),
    ];
    const show = (runId: string) => {
        app.run(`agentRunState.runId = "${runId}"`);
        return app.run("agentCommentsView()");
    };
    app.state.review = reviewFixture({ threads: threads(false), agentReviews: runs });
    const unrated = show("ar-agreed");
    assert.match(modelRow(unrated, "model-a"), /title="0 useful · 0 not useful · 3 not rated · 1 not kept by consensus, of 4 proposed/);
    assert.equal(modelCells(unrated, "model-a")[0], "0/3");
    assert.equal(modelCells(unrated, "model-b")[0], "0/0", "a decided model with no published findings has 0 of 0 useful");
    assert.equal(rowCells(totalRow(unrated))[0], "—", "agreeing votes are not usefulness ratings");
    for (const runId of ["ar-agreed", "ar-empty", "ar-old", "ar-running"]) assert.doesNotMatch(show(runId), /Quality:|\d+\/\d+ agreed/, runId);

    app.state.review = reviewFixture({ threads: threads(true), agentReviews: runs });
    const rated = show("ar-agreed");
    assert.equal(modelCells(rated, "model-a")[0], "2/3");
    assert.equal(rowCells(totalRow(rated))[0], "2/3");
});

test("final severity votes supersede reported severities in the approval gate", async () => {
    const app = await loadApp();
    const evidence = { source: "a", baseline: "b", validation: "c" };
    const vote = (severity?: string) => ({ model: "model-a", decision: "agree", ...(severity ? { severity } : {}), discussion: "d", rationale: "r" });
    const finding = (votes: unknown[]) => JSON.stringify({
        model: "model-a", runId: "r", revisionId: "r1", category: "issue", assessment: "confirmed", severity: "required", evidence, votes,
        contributions: [{ model: "model-a", body: "b", evidence, assessment: "confirmed", severity: "fyi" }],
    });
    const approval = (votes: unknown[]) => app.run<{ state: string; reason: string }>(`findingApproval({ status: "active", messages: [], agentReview: ${finding(votes)} }, "r1")`);
    assert.match(approval([]).reason, /FYI or non-actionable/, "without votes the reported FYI blocks approval");
    assert.equal(approval([]).state, "blocked");
    assert.equal(approval([vote("required"), vote("optional")]).state, "ready", "agreeing votes supersede the reported FYI");
    assert.match(approval([vote("required"), vote("fyi")]).reason, /voted this finding FYI/);
});

test("Ponytail simplifications retain each contributing model's wording and evidence", async () => {
    const app = await loadApp();
    const models = ["model-a", "model-b"];
    app.state.review = reviewFixture({
        agentReviews: [{
            runId: "ar-one", state: "completed", focus: "both", revisionId: "r1", protocol: "consensus-v1", models,
            results: models.map((model, index) => ({
                model, state: "completed", threadIds: [], summary: "Inspected the diff.",
                ponytail: { status: "used", summary: "Checked opportunities.", benefits: [{
                    proposal: `Proposal ${index}`, benefit: `Benefit ${index}`,
                    evidence: { source: `Source ${index}`, baseline: `Baseline ${index}`, validation: `Validation ${index}` },
                }] },
            })),
            consensus: [{
                kind: "ponytail", sources: models.map((model) => ({ model, index: 0 })),
                votes: models.map((model) => ({ model, decision: "agree", discussion: "Discussed.", rationale: "Supported." })),
            }],
        }],
    });
    const html = app.run("agentCommentsView()");
    for (const index of [0, 1]) {
        for (const field of ["Proposal", "Benefit", "Source", "Baseline", "Validation"]) {
            assert.match(html, new RegExp(`${field} ${index}`));
        }
    }
});

test("Ponytail simplifications label agreed and disputed votes and keep pending and incomplete proposals as unvoted records", async () => {
    const app = await loadApp();
    const benefit = (label: string) => ({
        proposal: `${label} proposal`, benefit: `${label} benefit`,
        evidence: { source: `${label} source`, baseline: `${label} baseline`, validation: `${label} validation` },
    });
    const result = (benefits: ReturnType<typeof benefit>[]) => ({
        model: "model-a", state: "completed", threadIds: [], summary: "Inspected.",
        ponytail: { status: "used", summary: "Checked opportunities.", benefits },
    });
    const votes = (decision: string) => [
        { model: "model-a", decision: "agree", discussion: "Discussed.", rationale: "Supported." },
        { model: "model-b", decision, discussion: "Discussed.", rationale: "Reviewed." },
    ];
    app.state.review = reviewFixture({ agentReviews: [
        { runId: "completed", state: "completed", focus: "both", revisionId: "r1", protocol: "consensus-v1", ponytailThreadId: "overview",
            models: ["model-a", "model-b"], results: [result([benefit("Agreed"), benefit("Disputed")])],
            consensus: [
                { kind: "ponytail", sources: [{ model: "model-a", index: 0 }], votes: votes("agree") },
                { kind: "ponytail", sources: [{ model: "model-a", index: 1 }], votes: votes("disagree") },
            ] },
        { runId: "running", state: "running", focus: "both", revisionId: "r1", protocol: "consensus-v1",
            models: ["model-a"], results: [result([benefit("Pending")])] },
        { runId: "partial", state: "partial", focus: "both", revisionId: "r1", protocol: "consensus-v1",
            models: ["model-a"], results: [result([benefit("Incomplete")])] },
    ] });
    const show = (runId: string) => {
        app.run(`agentRunState.runId = "${runId}"`);
        return app.run("agentCommentsView()");
    };
    const entry = (html: string, label: string) => {
        const start = html.indexOf(`${label} proposal`);
        assert.notEqual(start, -1, `${label} proposal is visible`);
        const text = html.slice(start, html.indexOf("</details>", start));
        for (const field of ["source", "baseline", "validation"]) assert.match(text, new RegExp(`${label} ${field}`));
        return text;
    };
    const completed = show("completed");
    assert.match(required(completed.match(/<section class="ar-dense-head"[^>]*>(.*?)<\/section>/s)?.[1]), /Simplification: /);
    assert.match(completed, /<h3>Simplification · 1 agreed<\/h3>/, "a disputed proposal is not a second published opportunity");
    assert.match(completed, /<span class="ar-severity">Agreed<\/span> Agreed proposal/);
    assert.match(completed, /<span class="ar-severity">Not published<\/span> Disputed proposal/);
    entry(completed, "Agreed");
    entry(completed, "Disputed");
    assert.doesNotMatch(completed, /Reported, not voted/);
    for (const [runId, label] of [["running", "Pending"], ["partial", "Incomplete"]] as const) {
        const html = show(runId);
        assert.match(html, /<summary>Reported, not voted · 1 proposal<\/summary>/, runId);
        assert.doesNotMatch(entry(html, label), /ar-severity/, "independent proposals must not mix in later vote outcomes");
    }
});

test("an older run's simplification report moves from the Overview to its run; newer runs list simplification findings with line estimates", async () => {
    const app = await loadApp();
    const report = { threadId: "report", kind: "overview", status: "active", ponytailReport: { runId: "legacy", revisionId: "r1" },
        messages: [{ messageId: "report", author: "agent", body: "Simplification report body", createdAt: "2026-01-01" }] };
    const simplification = (threadId: string, lineEstimate?: unknown) => ({ threadId, kind: "overview", status: "active",
        messages: [{ messageId: threadId, author: "agent", body: `Simplify ${threadId}. Rationale.`, createdAt: "2026-01-01" }],
        agentReview: { runId: "unified", model: "model-a", revisionId: "r1", severity: "optional", category: "simplification", assessment: "confirmed", evidence, ...(lineEstimate ? { lineEstimate } : {}) } });
    app.state.review = reviewFixture({
        agentReviews: [
            { runId: "legacy", state: "completed", focus: "both", revisionId: "r1", models: ["model-a"],
                results: [{ model: "model-a", state: "completed", threadIds: [], ponytail: { status: "used", summary: "", benefits: [] } }] },
            { runId: "unified", state: "completed", focus: "both", revisionId: "r1", protocol: "consensus-v1", unifiedSimplification: true,
                models: ["model-a"], results: [], consensus: [] },
        ],
        threads: [report, simplification("merge", { ranges: [{ path: "f.ts", startLine: 1, endLine: 10 }], replacementLines: 4 }), simplification("inline")],
    });
    app.state.agentReviewAvailable = true;
    app.state.settings = settingsFixture();
    app.run("renderSide()");
    const side = app.node("#side").innerHTML;
    assert.match(side, /<span class="name">Overview<\/span>.*class="discussion-total"[^>]*>2\/2 discussions<\/span>/, "reports do not count as discussions or outstanding work");
    assert.match(side, /<span class="name">Agent reviews<\/span>.*class="discussion-total"[^>]*>2\/2 discussions<\/span>/, "a standalone report is available under its run but is not a finding");
    assert.doesNotMatch(app.run("overviewView()"), /Simplification report body/);

    app.run(`agentRunState.runId = "unified"`);
    const unified = app.run("agentCommentsView()");
    assert.match(unified, /<h3>Simplification · 2 agreed<\/h3>/);
    assert.match(unified, /data-action="agent-run-show" data-value="merge".*?data-estimate[^>]*>−6 lines</s);
    assert.match(unified, /data-action="agent-run-show" data-value="inline".*?data-estimate[^>]*>Lines not estimated</s);
    assert.doesNotMatch(unified, /Simplification report/);
    await clicker(app)("agent-run-show", { value: "inline" });
    assert.equal(app.run("agentRunState.selected"), "inline", "a listed simplification opens its finding");

    await clicker(app)("jump", { thread: "report" });
    assert.deepEqual([required(app.state.view).type, app.run("agentRunState.runId")], ["agent-comments", "legacy"], "jumping to a report opens its run");
    const legacyHtml = app.run<string>("agentCommentsView()");
    assert.match(legacyHtml, /<h4 class="ar-report-head">Simplification report<\/h4>.*data-thread-id="report".*Simplification report body/s);
    const reportHeader = required(legacyHtml.match(/data-thread-id="report"><div class="thread-head">(.*?)<\/div>/s)?.[1]);
    assert.match(reportHeader, /<span class="loc">Overall<\/span>/);
    assert.doesNotMatch(reportHeader, /data-action="jump"/);
});

test("agreed finding exposes all reviewer evidence and votes without treating them as HTML", async () => {
    const app = await loadApp();
    const finding = {
        model: "model-a", category: "issue", assessment: "confirmed", severity: "required",
        runId: "run", revisionId: "r1", evidence: { source: "source", baseline: "base", validation: "checked" },
        contributions: [
            { model: "model-a", body: "Original", evidence: { source: "source", baseline: "base", validation: "checked" } },
            { model: "model-b", body: "<script>alert(1)</script>", evidence: { source: "other", baseline: "old", validation: "verified" },
                assessment: "confirmed", severity: "optional", anchor: { revisionId: "r1", path: "a.ts", side: "new", startLine: 2, endLine: 3 } },
        ],
        votes: [{ model: "model-b", decision: "agree", discussion: "<discussion>", rationale: "<reason>" }],
    };
    const html = app.run(`(() => {
        const thread = {
            threadId: "evidence", kind: "overview", status: "active", author: "agent", createdAt: "",
            anchor: null, location: null, messages: [], agentReview: ${JSON.stringify(finding)},
        };
        return findingEvidenceHtml(threadView(thread, threadViewContext()).findingEvidence);
    })()`);
    assert.match(html, /a\.ts.*new.*2/);
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /&lt;discussion&gt;/);
    assert.doesNotMatch(html, /<script>|<discussion>|<reason>/);
});

test("FYI contribution disables approval even when the grouped severity is actionable", async () => {
    const app = await loadApp();
    const evidence = { source: "source", baseline: "baseline", validation: "validation" };
    const approval = app.run<(thread: unknown, revisionId: string) => { state: string; reason: string }>("findingApproval")({
        status: "active", messages: [],
        agentReview: { assessment: "confirmed", severity: "required", revisionId: "r1", evidence, contributions: [{ model: "model-b", severity: "fyi", evidence }] },
    }, "r1");
    assert.equal(approval.state, "blocked");
    assert.match(approval.reason, /FYI/);
});

test("findingApproval preserves approvals and distinguishes unchanged files from findings needing revalidation", async () => {
    const app = await loadApp();
    const evidence = { source: "source", baseline: "baseline", validation: "validation" };
    const check = (status: string, finding: Record<string, unknown> | undefined, current: string | undefined) => app.run<{ state: string; reason: string }>(
        `findingApproval(${JSON.stringify({ status, messages: [], agentReview: finding && { assessment: "confirmed", severity: "required", revisionId: "r1", evidence, ...finding } })}, ${JSON.stringify(current)})`);
    assert.equal(check("active", {}, "r1").state, "ready");
    assert.equal(check("active", { approvalMessageId: "m" }, "r2").state, "approved");
    assert.equal(check("closed", {}, "r1").state, "closed");
    assert.equal(check("closed", {}, "r2").state, "closed", "a closed finding is not reported as outdated");
    const recheck = check("active", {}, "r2");
    assert.equal(recheck.state, "revalidate");
    assert.match(recheck.reason, /Reviewed on r1; current code is r2\. Recheck/);
    assert.equal(check("active", { fileCheck: { revisionId: "r2", unchanged: true } }, "r2").state, "ready");
    assert.equal(check("active", { fileCheck: { revisionId: "r2", unchanged: true } }, "r3").state, "revalidate", "a file check never applies to a later revision");
    assert.equal(check("active", { fileCheck: { revisionId: "r2", unchanged: false } }, "r2").state, "revalidate");
    assert.equal(check("active", { assessment: "rejected" }, "r2").state, "blocked", "rechecking does not authorize an unconfirmed finding");
    for (const assessment of ["pre-existing", "rejected", "unverified", undefined]) {
        assert.equal(check("active", { assessment }, "r1").state, "blocked");
    }
    assert.equal(check("active", { severity: "fyi" }, "r1").state, "blocked");
    assert.equal(check("active", { evidence: { ...evidence, baseline: "" } }, "r1").state, "blocked");
    assert.equal(check("active", undefined, "r1").state, "blocked");
    assert.equal(check("active", {}, undefined).state, "outdated");
});

test("finding thread renderer wires the view actions and escapes evidence", async () => {
    const app = await loadApp();
    const thread = {
        threadId: "t-model", kind: "overview", status: "active", messages: [{ messageId: "m", author: "agent", body: "A suggestion", createdAt: new Date().toISOString() }],
        agentReview: {
            model: "<model>", category: "simplification", revisionId: "r1", assessment: "confirmed", severity: "optional",
            evidence: { source: "source <unsafe>", baseline: "The old flow has the same behavior.", validation: "Compared side effects; no tests run." },
        },
    };
    app.state.review = reviewFixture({ threads: [thread] });
    const html = () => app.run<string>("threadHtml(state.review.threads[0])");
    assert.match(html(), /&lt;model&gt; \/ simplification/);
    assert.match(html(), /data-action="approve-finding"[^>]*>Approve/);
    const approveButton = required(html().match(/<button[^>]*data-action="approve-finding"[^>]*>/)?.[0]);
    assert.doesNotMatch(approveButton, /\sdisabled(?:\s|>|=)/);
    assert.match(html(), /data-action="discuss-finding"/);
    assert.match(html(), /Agent assessment|Assessment reported by the coordinating agent/);
    assert.match(html(), />Confirmed<\/span>/);
    assert.match(html(), />Optional<\/span>/);
    assert.match(html(), /Evidence and verification/);
    assert.match(html(), /source &lt;unsafe&gt;/);
    assert.doesNotMatch(html(), /<unsafe>/);
});

const evidence = { source: "source", baseline: "baseline", validation: "validation" };

function nextStepFixture(run: Record<string, unknown>, findings: Array<{ id: string; revisionId?: string; triage?: string; usefulness?: string; severity?: string; approved?: boolean }>, currentRevisionId = "r1") {
    return reviewFixture({
        currentRevisionId,
        threads: findings.map((f) => ({
            threadId: f.id, kind: "line", status: "active", messages: [{ messageId: `${f.id}-m`, author: "agent", body: `Finding ${f.id}`, createdAt: "2026-01-01" }],
            agentReview: {
                runId: "ar-next", model: "model-a", revisionId: f.revisionId ?? "r1", category: "bug", assessment: "confirmed", severity: f.severity ?? "required", evidence,
                ...(f.triage ? { triage: { decision: f.triage, reason: "Because." } } : {}), ...(f.usefulness ? { usefulness: f.usefulness } : {}),
                ...(f.approved ? { approvalMessageId: "sent" } : {}),
            },
        })),
        agentReviews: [{ runId: "ar-next", state: "completed", focus: "both", revisionId: "r1", models: ["model-a"], results: [], ...run }],
    });
}

test("open findings of a finished run say why they were not applied", async () => {
    const app = await loadApp();
    const next = () => {
        const html = app.run<string>("agentCommentsView()");
        return { html, section: html.match(/<section class="ar-next"[^>]*>.*?<\/section>/s)?.[0] ?? "" };
    };
    const findings = [{ id: "t1" }, { id: "t2", triage: "skip" }, { id: "t3", triage: "ask" }, { id: "t4", approved: true }];

    app.state.review = nextStepFixture({}, findings);
    assert.match(next().section, /Next step · 2 open findings/);
    assert.match(next().section, /This review was read-only, so no one decided what to fix\./);

    app.state.review = nextStepFixture({ triageMode: "ask", triage: { state: "completed" } }, findings);
    assert.match(next().section, /Your setting asks you before fixing, so nothing was applied automatically\./);

    app.state.agentReviewSettingsAvailable = true;
    app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", skipDialog: false, triageMode: "required" };
    app.state.review = nextStepFixture({ triageMode: "required", triage: { state: "completed" } }, [{ id: "opt", severity: "optional", triage: "fix" }]);
    assert.match(next().section, /only recommended Required and Critical fixes/);
    assert.match(next().section, /Apply 1 finding/);
    assert.doesNotMatch(next().section, /agent-auto-apply/);

    app.state.review = nextStepFixture({ triageMode: "auto", triage: { state: "completed" } }, findings);
    assert.match(next().section, /Consensus decided not to apply these automatically: 1 need your input, 1 got no decision\./);

    app.state.review = nextStepFixture({ triageMode: "auto", triage: { state: "failed", error: "model unavailable" } }, findings);
    assert.match(next().section, /The consensus session could not decide what to fix: model unavailable/);

    app.state.review = nextStepFixture({ triageMode: "auto", triage: { state: "completed" } }, [{ id: "t4", approved: true }]);
    assert.equal(next().section, "", "nothing is left to apply once every finding is approved");
    app.state.review = nextStepFixture({ state: "running" }, findings);
    assert.equal(next().section, "", "a running review has not finished deciding");
});

test("a finished review retains its report after edits and shows remaining fix work without demanding a rerun", async () => {
    const app = await loadApp();
    app.state.agentReviewSettingsAvailable = true;
    app.state.agentReviewAvailable = true;
    app.state.review = nextStepFixture({ triageMode: "auto", triage: { state: "completed" } }, [{ id: "t1" }, { id: "t2" }], "r2");
    const html = app.run<string>("agentCommentsView()");
    assert.doesNotMatch(html, /No review has run on|Status: Outdated|data-state="outdated"/);
    assert.match(html, /class="ar-run-picker">Review <select/);
    assert.match(html, /class="ar-run-state" data-state="needs-attention">Needs attention<\/strong>/);
    assert.doesNotMatch(html, /Code changed since review|This review covers r1/, "changed code alone is not presented as something to act on");
    assert.doesNotMatch(html, /code changed ·/, "the picker does not repeat it either");
    assert.doesNotMatch(html, /Findings cannot be applied to changed code/);
    assert.match(html, /class="ar-rerun" data-action="agent-review"[^>]*>Rerun on r2<\/button>/);
    assert.match(html, /data-action="agent-apply-findings"[^>]*>Recheck &amp; apply 2 findings<\/button>/);
    assert.equal((html.match(/data-outdated/g) ?? []).length, 2, "each finding needing rechecking is tagged on its row");
    assert.match(html, /Recheck · r1/);
    app.run('agentRunState.findingId = "t1"');
    const threadHtml = app.run<string>("state.review.threads.map((thread) => threadHtml(thread)).join('')");
    assert.match(threadHtml, /class="finding-note" data-state="revalidate">Reviewed on r1; current code is r2/);
    assert.match(threadHtml, /data-action="approve-finding"[^>]*data-revalidate="true"[^>]*>Recheck &amp; apply<\/button>/);
    assert.doesNotMatch(threadHtml, /data-action="approve-finding"[^>]*disabled/);
    await clicker(app)("agent-review");
    assert.equal(app.state.dialog?.revisionId, "r2", "Rerun opens a review of the current revision");
});

test("bulk rechecking preserves approvals and requests current-code checks only where needed", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse({ ok: true });
        },
    });
    app.run("render = () => {}; loadState = async () => {}");
    app.state.review = nextStepFixture({}, [
        { id: "changed" }, { id: "untouched" }, { id: "approved", approved: true }, { id: "skip", triage: "skip" },
    ], "r2");
    app.run('state.review.threads[1].agentReview.fileCheck = { revisionId: "r2", unchanged: true }');
    await clicker(app)("agent-apply-findings", { run: "ar-next" });
    assert.deepEqual(posts, [
        ["/api/threads/changed/approve", { revisionId: "r2", revalidate: true }],
        ["/api/threads/untouched/approve", { revisionId: "r2" }],
    ]);
});

test("Recheck and apply explicitly requests revalidation without starting another agentic review", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse({ ok: true });
        },
    });
    app.run("render = () => {}; loadState = async () => {}");
    app.state.review = nextStepFixture({}, [{ id: "changed" }], "r2");
    await clicker(app)("approve-finding", { thread: "changed", revalidate: "true" });
    assert.deepEqual(posts, [["/api/threads/changed/approve", { revisionId: "r2", revalidate: true }]]);
    assert.match(app.node("#toast").textContent, /recheck before applying/);
    assert.equal(app.state.approving.size, 0);
});

test("Apply approves only the findings consensus kept, and always-apply saves the automatic-fix default", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse(url.endsWith("agent-review-settings") ? requestBody(opts).defaults : { ok: true });
        },
    });
    app.run("render = () => {}; loadState = async () => {}");
    app.state.agentReviewSettingsAvailable = true;
    app.state.agentReviewSettings = { models: ["model-a", "model-b"], focus: "both", intent: "", skipDialog: true };
    app.state.review = nextStepFixture({ triageMode: "ask", triage: { state: "completed" } }, [
        { id: "keep" }, { id: "fix", triage: "fix" }, { id: "skip", triage: "skip" }, { id: "no", usefulness: "not-useful" }, { id: "done", approved: true },
    ]);
    const section = () => required(app.run<string>("agentCommentsView()").match(/<section class="ar-next"[^>]*>.*?<\/section>/s)?.[0]);
    assert.match(section(), /data-action="agent-apply-findings" data-run="ar-next"[^>]*>Apply 2 findings<\/button>/);
    assert.match(section(), /data-action="agent-auto-apply"[^>]*>Always apply all eligible findings<\/button>/);

    const click = clicker(app);
    await click("agent-apply-findings", { run: "ar-next" });
    assert.deepEqual(posts, [["/api/threads/keep/approve", { revisionId: "r1" }], ["/api/threads/fix/approve", { revisionId: "r1" }]]);
    assert.match(app.node("#toast").textContent, /Approved 2 findings and sent them to the coding agent\./);
    assert.equal(app.state.approving.size, 0);

    posts.length = 0;
    await click("agent-apply-findings", { run: "another-run" });
    assert.deepEqual(posts, [], "a button for a different run applies nothing");

    await click("agent-auto-apply");
    assert.deepEqual(posts, [["/api/agent-review-settings", { defaults: { models: ["model-a", "model-b"], focus: "both", intent: "", skipDialog: true, triageMode: "auto" } }]],
        "the other saved defaults are kept as they were");
    assert.equal(required(app.state.agentReviewSettings).triageMode, "auto");
    assert.match(section(), /Automatic fixes are on for new reviews\./);
    assert.doesNotMatch(section(), /agent-auto-apply/);
});

test("a failed bulk Apply reports which findings were not delivered", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return url.includes("/bad/") ? jsonResponse({ error: { message: "stale" } }, 409) : jsonResponse({ error: "transport unavailable" });
        },
    });
    app.run("render = () => {}; loadState = async () => {}; scheduleReload = () => {}");
    app.state.review = nextStepFixture({ triageMode: "ask", triage: { state: "completed" } }, [{ id: "bad" }, { id: "lost" }]);
    await clicker(app)("agent-apply-findings", { run: "ar-next" });
    assert.equal(posts.length, 2, "one failure does not stop the remaining approvals");
    assert.match(app.node("#toast").textContent, /Approved 1 of 2; 1 not delivered; 1 rejected: stale\. Retry in the thread\./);
    assert.equal(app.node("#toast").className, "error");
    assert.equal(app.state.approving.size, 0);
});

test("without saved defaults the banner offers to set up automatic fixes", async () => {
    const app = await loadApp();
    app.state.review = nextStepFixture({ triageMode: "ask", triage: { state: "completed" } }, [{ id: "t1" }]);
    const html = () => app.run<string>("agentCommentsView()");
    assert.doesNotMatch(html(), /Always apply|Set up automatic fixes/, "no control when settings are unavailable");
    app.state.agentReviewSettingsAvailable = true;
    assert.match(html(), /data-action="agent-review-configure"[^>]*>Set up automatic fixes…<\/button>/);
});

test("Discuss only opens a composer; Approve explicitly sends the finding and reports delivery failure", async () => {
    const posts: CapturedPost[] = [];
    const app = await loadApp({
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            return jsonResponse({ error: "transport unavailable" });
        },
    });
    app.run("render = () => {}; loadState = async () => {}; focusComposer = (key) => { state.focusedComposer = key; }");
    app.state.review = reviewFixture();
    const click = clicker(app);
    await click("discuss-finding", { thread: "t1" });
    assert.deepEqual(posts, [], "opening a discussion sends nothing");
    assert.equal(app.state.open.has("reply:t1"), true);
    assert.equal(app.state.focusedComposer, "reply:t1");
    await click("approve-finding", { thread: "t1" });
    assert.deepEqual(posts, [["/api/threads/t1/approve", { revisionId: "r1" }]]);
    assert.match(app.node("#toast").textContent, /delivery failed: transport unavailable/);
    assert.equal(app.state.approving.size, 0);
});

test("Resolve and Reactivate change thread status in one click, show progress, and keep the status when saving fails", async () => {
    const posts: CapturedPost[] = [];
    let fail = false;
    let release = () => {};
    const app = await loadApp({
        CSS: { escape: (value: string) => value },
        fetch: async (url: string, opts?: { method?: string; body?: string }) => {
            posts.push([url, requestBody(opts)]);
            await new Promise<void>((resolve) => { release = resolve; });
            return fail ? jsonResponse({ error: { message: "disk full" } }, 500) : jsonResponse({ ok: true });
        },
    });
    app.run("render = () => {}; loadState = async () => {}");
    const thread = { threadId: "t1", kind: "overview", status: "active", messages: [{ messageId: "m", author: "user", body: "Fix it", createdAt: "2026-01-01T00:00:00Z" }] };
    const html = () => app.run(`threadHtml(${JSON.stringify(thread)})`);
    assert.match(html(), /<button type="button" data-action="thread-status" data-thread="t1" data-status="resolved"[^>]*>Resolve<\/button>/);
    assert.doesNotMatch(html(), /Reactivate/);
    const click = clicker(app);
    thread.status = "active";
    app.state.review = reviewFixture({ threads: [thread] });
    app.state.expanded.add("t1");
    const resolving = click("thread-status", { thread: "t1", status: "resolved" });
    assert.match(html(), /disabled aria-busy="true">Resolving…<\/button>/);
    assert.match(html(), /data-action="status"[^>]*disabled/, "the header dropdown waits for the pending update");
    await click("thread-status", { thread: "t1", status: "resolved" });
    release();
    await resolving;
    assert.deepEqual(posts, [["/api/threads/t1/status", { status: "resolved" }]], "a second click while pending sends nothing");
    assert.equal(app.state.expanded.has("t1"), false, "a resolved thread collapses like one resolved from the dropdown");
    assert.match(html(), />Resolve<\/button>/);

    fail = true;
    thread.status = "resolved";
    const reactivating = click("thread-status", { thread: "t1", status: "active" });
    assert.match(html(), /disabled aria-busy="true">Reactivating…<\/button>/);
    release();
    await reactivating;
    assert.match(app.node("#toast").textContent, /disk full/);
    assert.equal(app.node("#toast").className, "error");
    assert.match(html(), /data-status="active" title="[^"]*">Reactivate<\/button>/, "the failed update leaves the button ready to retry");
    assert.equal(app.run("state.statusUpdates.size"), 0);
});

test("thread status buttons stay disabled through the reload and restore focus only when the user left it", async () => {
    let release = () => {};
    const app = await loadApp({
        CSS: { escape: (value: string) => value },
        fetch: async () => {
            await new Promise<void>((resolve) => { release = resolve; });
            return jsonResponse({ ok: true });
        },
    });
    app.run("var pendingDuringReload; render = () => {}; loadState = async () => { pendingDuringReload = state.statusUpdates.has('t1'); }");
    const thread = { threadId: "t1", kind: "line", status: "active", messages: [{ messageId: "m", author: "user", body: "Fix it", createdAt: "2026-01-01T00:00:00Z" }] };
    app.state.review = reviewFixture({ threads: [thread] });
    const click = clicker(app);

    let saving = click("thread-status", { thread: "t1", status: "resolved" });
    app.document.activeElement = { tagName: "TEXTAREA", dataset: { composer: "reply:t2" } };
    release();
    await saving;
    assert.equal(app.run("pendingDuringReload"), true, "the reload still sees the save in progress");
    assert.equal(app.run("state.statusUpdates.size"), 0);
    assert.deepEqual(app.focused, [], "focus stays in the composer the user moved to");

    // Reactivating a placed thread from Closed threads leaves only its Active threads row.
    app.document.activeElement = null;
    const findNode = app.document.querySelector;
    app.document.querySelector = (selector: string) => /^(\[data-thread-id|\.ar-issue)/.test(selector) ? null as unknown as MockNode : findNode(selector);
    saving = click("thread-status", { thread: "t1", status: "active" });
    release();
    await saving;
    assert.deepEqual(app.focused, ['.list-row [data-action="jump"][data-thread="t1"]']);

    // An agent finding whose detail closed keeps focus on its row in Agent reviews.
    app.document.querySelector = (selector: string) => selector.startsWith("[data-thread-id") ? null as unknown as MockNode : findNode(selector);
    saving = click("thread-status", { thread: "t1", status: "resolved" });
    release();
    await saving;
    assert.equal(app.focused.at(-1), '.ar-issue[data-value="t1"]');

    // Resolving an agent finding moves it into its run's closed fold; focus lands on that fold's summary.
    const summary = Object.assign(new MockElement("SUMMARY"), { focus: () => app.focused.push("closed-fold summary") });
    const fold = Object.assign(new MockElement("DETAILS"), { parentElement: null, querySelector: (selector: string) => (selector === ":scope > summary" ? summary : null) });
    const hidden = Object.assign(new MockElement("BUTTON"), {
        closest: (selector: string) => (selector === "details:not([open])" ? fold : null),
        focus: () => assert.fail("a button inside a closed fold cannot take focus"),
    });
    app.document.querySelector = (selector: string) => (selector.includes('[data-action="thread-status"]') ? hidden : null) as unknown as MockNode;
    saving = click("thread-status", { thread: "t1", status: "resolved" });
    release();
    await saving;
    assert.equal(app.focused.at(-1), "closed-fold summary");
});

test("file views show mode changes and side-specific EOF notes without selectable phantom lines", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const diff = "diff --git a/a.txt b/a.txt\nold mode 100644\nnew mode 100755\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-same\n\\ No newline at end of file\n+same\n";
    const [file] = parseUnifiedDiff(diff);
    app.state.files = [file];
    const html = app.run(`fileView(${JSON.stringify(file)}, { stacked: true })`);
    assert.match(html, /File mode: 100644 to 100755/);
    assert.match(html, /class="eof-note".*No newline at end of file \(old side\)/);
    assert.equal((html.match(/<tr class="row /g) ?? []).length, 2);
    const note = required(html.match(/<tr class="eof-note">.*?<\/tr>/))[0];
    assert.doesNotMatch(note, /data-h=|data-i=/, "EOF metadata does not change source row indices or selection");
    file.hunks[0].rows[0].noNewlineAtEnd = false;
    file.hunks[0].rows[1].noNewlineAtEnd = true;
    assert.match(app.run(`fileView(${JSON.stringify(file)}, { stacked: true })`), /No newline at end of file \(new side\)/);
    file.hunks = [];
    assert.match(app.run(`fileView(${JSON.stringify(file)}, { stacked: true })`), /File mode: 100644 to 100755/);
});

test("loads nullable values from review state and labels unavailable upstream counts", async () => {
    let review: unknown = reviewFixture({
        scope: "pending",
        base: null,
        currentRevisionId: null,
        revisions: [],
        git: { branch: "feature", headCommit: "abc", baseCommit: null, upstream: { name: "origin/feature", ahead: null, behind: null }, uncommittedFiles: 0 },
        description: { version: 1, revisionId: null, body: "Draft" },
    });

    const app = await loadApp({
        fetch: async (url: string) => {
            if (url === "/api/state") return jsonResponse({ review, session: { busy: null }, settings: settingsFixture() });
            if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
            throw new Error(`unexpected request ${url}`);
        },
    });
    app.run("render = () => {}");

    await app.run("loadState()");
    assert.equal(app.state.review.base, null);
    assert.equal(app.state.busy, null);
    assert.deepEqual(app.state.review.description, { version: 1, revisionId: null, body: "Draft" });

    review = reviewFixture({
        git: { branch: "feature", headCommit: "abc", baseCommit: "def", upstream: { name: "origin/feature", ahead: null, behind: null }, uncommittedFiles: 0 },
    });
    await app.run("loadState()");
    app.run("renderTop()");
    assert.match(app.node("#top").innerHTML, /↑\? ↓\?/);
});

test("revision reload preserves composer text and posts a changed-line draft against its original revision", async () => {
    const posts: Record<string, unknown>[] = [];
    const app = await loadApp({
        CSS: { escape: (value: string) => value },
        fetch: async (url: string, options?: { method?: string; body?: string }) => {
            if (options?.method === "POST") {
                posts.push(requestBody(options));
                return jsonResponse({ threadId: "posted" });
            }
            if (url === "/api/state") return jsonResponse({ review: reviewFixture({ currentRevisionId: "r2" }), settings: settingsFixture() });
            if (url === "/api/snapshot/r2") return jsonResponse({ revisionId: "r2", files: [] });
            throw new Error(`unexpected request ${url}`);
        },
    });
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture();
    const key = "line:file.ts:new:2-2";
    const textarea = { value: "unfinished feedback", dataset: { composer: key }, focus() {} };
    const box = Object.assign(new MockElement(), {
        dataset: { key, kind: "line", path: "file.ts", side: "new", start: "2", end: "2", revision: "r1" },
        querySelector: (selector: string) => selector === "textarea" ? textarea : { textContent: "Comment on L2" },
    });
    app.document.querySelectorAll = () => [box];
    app.document.querySelector = (selector: string) => selector.startsWith(".composer") ? box : app.node(selector);
    app.run(`composerHtml("hidden-change", { kind: "change", path: "other.ts", side: "new", startLine: 4, endLine: 4, alwaysOpen: true }); setDraft("hidden-change", "another unfinished comment")`);
    app.run("render = () => {}; state.selection = { path: 'file.ts', hunk: 0, from: 1, to: 1, anchor: 1, full: false }");
    await app.run("loadState()");
    assert.equal(app.state.review.currentRevisionId, "r2");
    assert.equal(app.state.selection, null, "old row indices are never reused on the new diff");
    const pinnedKey = `pinned:r1:${key}`;
    assert.equal(app.run(`getDraft(${JSON.stringify(pinnedKey)})`), "unfinished feedback");
    assert.equal(textarea.dataset.composer, pinnedKey, "focus follows the migrated draft");
    assert.equal(app.run(`getDraft(${JSON.stringify(key)})`), "", "the current revision can reuse the same selection");
    const pinned = app.run(`composerHtml(${JSON.stringify(pinnedKey)}, pinnedComposers.get(${JSON.stringify(pinnedKey)}))`);
    assert.match(pinned, /data-revision="r1"/);
    assert.match(pinned, /unfinished feedback/);
    const hidden = app.run(`composerHtml("pinned:r1:hidden-change", pinnedComposers.get("pinned:r1:hidden-change"))`);
    assert.match(hidden, /data-revision="r1"/);
    assert.match(hidden, /another unfinished comment/);
    const current = app.run(`composerHtml(${JSON.stringify(key)}, { kind: "line", path: "file.ts", startLine: 2, endLine: 2, alwaysOpen: true })`);
    assert.match(current, /data-revision="r2"/);
    await app.run(`submit(${JSON.stringify(pinnedKey)})`);
    assert.equal(posts[0].revisionId, "r1");
    assert.equal(posts[0].body, "unfinished feedback");
    assert.equal(app.read("pinnedComposers.size"), 1);
    app.run(`closeComposer("pinned:r1:hidden-change", true)`);
    assert.equal(app.read("pinnedComposers.size"), 0);
});

test("refresh drops empty selection contexts and pins later hidden drafts to the revision they were written against", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const options = `{ kind: "line", path: "file.ts", side: "new", startLine: 2, endLine: 2, alwaysOpen: true }`;
    app.run(`composerHtml("line:file.ts:new:2-2", ${options}); pinComposers()`);
    assert.equal(app.read("pinnedComposers.size"), 0);
    assert.equal(app.read("composerContexts.size"), 0);
    app.state.review.currentRevisionId = "r2";
    app.run(`composerHtml("line:file.ts:new:2-2", ${options}); setDraft("line:file.ts:new:2-2", "feedback on r2"); pinComposers()`);
    assert.equal(app.read(`pinnedComposers.get("pinned:r2:line:file.ts:new:2-2").revisionId`), "r2");
    app.state.review.currentRevisionId = "r3";
    assert.match(app.run(`composerHtml("line:file.ts:new:2-2", ${options})`), /data-revision="r3"/);
});

test("refresh does not pin empty visible composers and keeps file drafts visible when a file leaves the diff", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture();
    const empty = { value: "", dataset: { composer: "line:file.ts:new:2-2" } };
    const box = Object.assign(new MockElement(), {
        dataset: { key: empty.dataset.composer, kind: "line", path: "file.ts", side: "new", start: "2", end: "2", revision: "r1" },
        querySelector: (selector: string) => selector === "textarea" ? empty : null,
    });
    app.document.querySelectorAll = () => [box];
    app.run(`composerHtml("file:gone.ts", { kind: "file", path: "gone.ts", alwaysOpen: true }); setDraft("file:gone.ts", "keep this file comment"); pinComposers()`);
    assert.equal(app.read("pinnedComposers.size"), 1, "only the nonempty hidden file draft is pinned");
    app.state.review.currentRevisionId = "r2";
    app.run(`state.snapshot = { revisionId: "r2", files: [] }; state.view = { type: "file", path: "gone.ts" }; renderRuler = () => {}; render()`);
    assert.equal(app.read("state.view.type"), "overview");
    assert.match(app.node("#main").innerHTML, /keep this file comment/);
    assert.match(app.node("#main").innerHTML, /data-kind="file".*data-path="gone.ts"/);
});

test("an in-flight submission completes the migrated draft without deleting a new current-revision draft", async () => {
    let finishPost: (value: unknown) => void = () => { throw new Error("POST not started"); };
    const app = await loadApp({
        CSS: { escape: (value: string) => value },
        fetch: async (_url: string, options?: { method?: string; body?: string }) => {
            assert.equal(options?.method, "POST");
            return new Promise((resolve) => { finishPost = resolve; });
        },
    });
    app.state.review = reviewFixture();
    const textarea = { value: "sending original", dataset: { composer: "line:file.ts:new:2-2" } };
    const box = Object.assign(new MockElement(), {
        dataset: { key: textarea.dataset.composer, kind: "line", path: "file.ts", side: "new", start: "2", end: "2", revision: "r1" },
        querySelector: (selector: string) => selector === "textarea" ? textarea : null,
    });
    app.document.querySelectorAll = () => [box];
    app.document.querySelector = (selector: string) => selector.startsWith(".composer") ? box : app.node(selector);
    app.run("render = () => {}; loadState = async () => {}");
    const submitted = app.run<Promise<void>>(`submit("line:file.ts:new:2-2")`);
    app.run(`pinComposers(); state.review.currentRevisionId = "r2"; setDraft("line:file.ts:new:2-2", "new feedback")`);
    finishPost(jsonResponse({}));
    await submitted;
    assert.equal(app.read("pinnedComposers.size"), 0);
    assert.equal(app.run(`getDraft("line:file.ts:new:2-2")`), "new feedback");
});

test("a completed send cannot clear text or image drafts after switching reviews", async () => {
    let finishPost: (value: unknown) => void = () => { throw new Error("POST not started"); };
    const app = await loadApp({
        CSS: { escape: (value: string) => value },
        fetch: async () => new Promise((resolve) => { finishPost = resolve; }),
    });
    app.state.review = reviewFixture();
    const textarea = { value: "Original text", dataset: { composer: "overview:new" } };
    const box = Object.assign(new MockElement(), {
        dataset: { key: "overview:new", kind: "overview" },
        querySelector: (selector: string) => selector === "textarea" ? textarea : null,
    });
    app.document.querySelector = (selector: string) => selector.startsWith(".composer") ? box : app.node(selector);
    app.run(`render = () => {}; loadState = async () => {}; setDraftImages("overview:new", ["original-image"])`);
    const submitted = app.run<Promise<void>>(`submit("overview:new")`);
    app.state.review = reviewFixture({ reviewId: "another-review" });
    app.run(`state.pending.clear(); setDraft("overview:new", "Keep this"); setDraftImages("overview:new", ["keep-image"])`);
    finishPost(jsonResponse({}));
    await submitted;
    assert.equal(app.run(`getDraft("overview:new")`), "Keep this");
    assert.equal(app.run(`JSON.stringify(getDraftImages("overview:new"))`), '["keep-image"]');
});

test("deleting a separated duplicate addition keeps only the surviving draft inline", async () => {
    const block = (lines: string[]) => parseUnifiedDiff(
        `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1,${lines.length + 1} @@\n base\n${lines.map(line => `+${line}\n`).join("")}`,
    )[0].hunks;
    const app = await loadApp({
        original: block(["A", "X", "M", "X", "B"]),
        leftRemoved: block(["A", "M", "X", "B"]),
        rightRemoved: block(["A", "X", "M", "B"]),
        neitherIdentifiable: block(["A", "X", "B"]),
        repeated: block(["X", "M", "X", "M", "X"]),
        middleRemoved: block(["X", "M", "M", "X"]),
    });
    assert.deepEqual(app.read(`(() => {
        const drafts = [2, 4].map(i => linePlace(original, 0, i, "base"));
        return [leftRemoved, rightRemoved, neitherIdentifiable].map(hunks =>
            drafts.map(draft => findLine(draft, hunks, "base")));
    })()`), [[null, "r0:3"], ["r0:2", null], [null, null]]);
    assert.deepEqual(app.read(`[1, 3, 5].map(i => findLine(linePlace(repeated, 0, i, "base"), middleRemoved, "base"))`),
        ["r0:1", null, "r0:4"]);
});

test("pinned drafts keep their occurrence in mixed context and added copies across a base change", async () => {
    const hunk = (rows: string) => parseUnifiedDiff(`diff --git a/f b/f\n--- a/f\n+++ b/f\n${rows}\n`)[0].hunks[0];
    const unchanged = hunk("@@ -1 +1,3 @@\n X\n+X\n+Y");
    const beforeCommit = hunk("@@ -1 +1,3 @@\n+X\n X\n+Y");
    const afterCommit = hunk("@@ -1,2 +1,3 @@\n X\n X\n+Y");
    const replacement = hunk("@@ -1,2 +1,3 @@\n X\n-Z\n+X\n+Y");
    const oneMoreCopy = hunk("@@ -1 +1,4 @@\n X\n+X\n+X\n+Y");
    const app = await loadApp({ unchanged, beforeCommit, afterCommit, replacement, oneMoreCopy });
    assert.deepEqual(app.read(`[
        findLine(linePlace([unchanged], 0, 1, "before"), [unchanged], "after"),
        findLine(linePlace([beforeCommit], 0, 0, "before"), [afterCommit], "after"),
        findLine(linePlace([replacement], 0, 2, "before"), [afterCommit], "after"),
        findLine(linePlace([unchanged], 0, 1, "before"), [oneMoreCopy], "after")
    ]`), ["r0:1", "r0:0", "r0:1", null]);
});

test("a partial commit can split a visible pair across a full-file gap without changing the draft's occurrence", async () => {
    const file = (hunk: string) => parseUnifiedDiff(`diff --git a/f b/f\n--- a/f\n+++ b/f\n${hunk}\n`)[0];
    const before = file("@@ -1,3 +1,4 @@\n A\n+X\n X\n B");
    const after = file("@@ -3,2 +3,3 @@\n X\n B\n+Y");
    const atStart = file("@@ -1,2 +1,3 @@\n+X\n A\n B");
    const oneLineGap = file("@@ -2,2 +2,3 @@\n A\n B\n+Y");
    const app = await loadApp({ before, after, atStart, oneLineGap });
    assert.deepEqual(app.read(`(() => {
        const a = buildFullFile(before, ["A", "X", "X", "B"]);
        const b = buildFullFile(after, ["A", "X", "X", "B", "Y"]);
        const c = buildFullFile(atStart, ["X", "A", "B"]);
        const d = buildFullFile(oneLineGap, ["X", "A", "B", "Y"]);
        const map = (original, h, i, refreshed) => findLine(linePlace(original.hunks, h, i, "before"), refreshed.hunks, "after");
        return [map(a, 0, 1, b), map(b, 1, 0, a), map(c, 0, 0, d)];
    })()`), ["r0:1", "r0:2", "r0:0"]);
});

test("pinned composer text and original revision survive reload and scope switches", async () => {
    let activeReview = reviewFixture();
    const fetch: MockFetch = async (url) => {
        if (url === "/api/state") return jsonResponse({ review: activeReview, settings: settingsFixture() });
        if (url.startsWith("/api/snapshot/")) return jsonResponse({ revisionId: activeReview.currentRevisionId, files: [] });
        throw new Error(`unexpected request ${url}`);
    };
    const app = await loadApp({ fetch });
    app.run("renderRuler = () => {}");
    await app.run("loadState()");
    const key = "line:file.ts:new:2-2";
    app.run(`composerHtml(${JSON.stringify(key)}, { kind: "line", path: "file.ts", side: "new", startLine: 2, endLine: 2, revisionId: "r1", alwaysOpen: true }); setDraft(${JSON.stringify(key)}, "keep across reload"); pinComposers()`);
    const pinnedKey = `pinned:r1:${key}`;
    assert.ok(app.localStorage.getItem("sr:r:draft:" + pinnedKey));
    assert.ok(app.localStorage.getItem("sr:r:pinned-composers"));

    activeReview = reviewFixture({ reviewId: "pending-review", currentRevisionId: "p1", scope: "pending" });
    await app.run("loadState()");
    assert.equal(app.read("pinnedComposers.size"), 0, "another scope does not display this draft");
    activeReview = reviewFixture();
    await app.run("loadState()");
    assert.equal(app.read(`pinnedComposers.get(${JSON.stringify(pinnedKey)}).revisionId`), "r1");
    assert.match(app.run(`composerHtml(${JSON.stringify(pinnedKey)}, pinnedComposers.get(${JSON.stringify(pinnedKey)}))`), /keep across reload/);

    const reloaded = await loadApp({ fetch, localStorage: app.localStorage });
    reloaded.run("renderRuler = () => {}");
    await reloaded.run("loadState()");
    assert.equal(reloaded.read(`pinnedComposers.get(${JSON.stringify(pinnedKey)}).revisionId`), "r1");
    assert.match(reloaded.run(`composerHtml(${JSON.stringify(pinnedKey)}, pinnedComposers.get(${JSON.stringify(pinnedKey)}))`), /keep across reload/);
});

test("the sidebar shows review scope near the file tree, and learning controls only when settings are known", async () => {
    const app = await loadApp();
    const top = () => {
        app.run("renderTop()");
        return app.node("#top").innerHTML;
    };
    const footer = () => {
        app.run("renderLoadStatus()");
        return app.node("#review-status-controls").innerHTML;
    };
    const side = () => {
        app.run("renderSide()");
        return app.node("#side").innerHTML;
    };
    const choices = () => app.run<string>("comparisonHtml(state.review)");
    app.state.settings = settingsFixture({ configured: true });

    app.state.review = reviewFixture();
    let html = top();
    assert.doesNotMatch(html, /data-scope=/);
    assert.match(side(), /data-menu="comparison".*<span>All changes<\/span>/);
    assert.match(choices(), /data-scope="all" aria-pressed="true"/);
    assert.match(choices(), /data-scope="pending" aria-pressed="false"/);
    assert.doesNotMatch(choices(), />3 files</, "Git status is not the inactive scope's diff count");
    assert.match(html, /change-context-heading.*Revision captured 2026.*r1 · 2 files.*<\/div><div class="change-context-details">/s);
    assert.match(html, /<span class="muted">vs<\/span><span class="pill mono" title="merge-base def">main<\/span>/);
    assert.match(html, /↑1 ↓2/);
    assert.match(html, />3 uncommitted</);
    assert.doesNotMatch(choices(), /disabled/);

    const pr = (overrides: Record<string, unknown> = {}) => ({
        number: 7, url: "https://github.com/SergeyTeplyakov/Self-Review/pull/7", state: "open",
        baseRefName: "main", headRefOid: "c0ffee", mergedAt: null, closedAt: null, mergeCommitOid: null, ...overrides,
    });
    app.state.pullRequest = pr();
    app.state.pullRequestStatus = { checkedAt: "2026-01-02T00:00:00Z", error: null, commitsAfterHead: 2 };
    html = top();
    assert.match(html, /<a class="pill pr-link pr-open" href="https:\/\/github\.com\/SergeyTeplyakov\/Self-Review\/pull\/7" target="_blank" rel="noopener noreferrer" data-external-link title="[^"]*">PR #7 · Awaiting merge<\/a>/);
    assert.match(html, /<span class="pill warn local-work"[^>]*>Not in PR #7: 2 commits · 3 uncommitted<\/span>/, "local work outside the open PR is called out separately");
    assert.doesNotMatch(html, />3 uncommitted</);
    assert.doesNotMatch(html, /Completed/);

    app.state.pullRequestStatus = { checkedAt: "2026-01-02T00:00:00Z", error: "gh: network unreachable", commitsAfterHead: null };
    html = top();
    assert.match(html, /class="pill pr-link pr-stale warn"[^>]*title="Last known state: open\. Could not check[^"]*gh: network unreachable[^"]*">PR #7 · status may be stale<\/a>/);
    app.state.pullRequest = pr({ state: "merged", mergedAt: "2026-01-02T00:00:00Z" });
    assert.doesNotMatch(top(), /Completed/, "a failed lookup never reports a completion it did not observe");
    app.state.pullRequest = null;
    assert.match(top(), /<span class="pill muted pr-stale"[^>]*>PR status unknown<\/span>/);

    app.state.pullRequestStatus = { checkedAt: "2026-01-02T00:00:00Z", error: null, commitsAfterHead: 1 };
    app.state.pullRequest = pr({ state: "merged", mergedAt: "2026-01-02T00:00:00Z" });
    html = top();
    assert.match(html, /class="pill pr-link pr-completed"[^>]*>Completed · PR #7 merged into main · [^<]+<\/a>/);
    assert.match(html, />After PR #7: 1 commit · 3 uncommitted</, "work after the merged PR stays visible");

    app.state.pullRequest = pr({ state: "closed", closedAt: "2026-01-02T00:00:00Z" });
    html = top();
    assert.match(html, />PR #7 closed without merging<\/a>/);
    assert.match(html, />3 uncommitted</);
    assert.doesNotMatch(html, /local-work|Completed/);

    app.state.pullRequest = null;
    app.state.pullRequestStatus = null;
    assert.doesNotMatch(top(), /PR #7/);

    app.state.review = reviewFixture({ git: { branch: "feature", uncommittedFiles: 0 } });
    html = top();
    assert.match(html, /no upstream/);
    assert.doesNotMatch(html, /\d+ uncommitted/);

    app.state.review = reviewFixture({ scope: "pending", title: "feature (pending changes)", branch: 'x"><img src=1>' });
    html = top();
    assert.doesNotMatch(html, /data-scope=/);
    assert.match(side(), /data-menu="comparison".*<span>Uncommitted changes<\/span>/);
    assert.match(choices(), /data-scope="all" aria-pressed="false"/);
    assert.match(choices(), /data-scope="pending" aria-pressed="true"/);
    assert.match(html, /<span class="muted">uncommitted changes only<\/span>/);
    assert.doesNotMatch(html, />vs<|merge-base|↑|no upstream|\d+ uncommitted|<img/, "pending changes have no base, upstream or uncommitted count to show");

    app.state.switching = true;
    assert.equal(required(choices().match(/ disabled/g)).length, 2, "both scope buttons are disabled while a switch is in flight");
    app.state.switching = false;

    for (const autoSaveLearnedRules of [false, true]) {
        app.state.settings = settingsFixture({ autoSaveLearnedRules, configured: true });
        assert.match(top(), new RegExp(`<details class="review-settings-menu"><summary[^>]*>Settings</summary>.*<button data-action="configure"[^>]*>Manual review settings`, "s"), String(autoSaveLearnedRules));
        assert.doesNotMatch(app.node("#top").innerHTML, /Delivery:|Auto-save learned rules:/);
        assert.doesNotMatch(footer(), /Auto-save learned rules/, String(autoSaveLearnedRules));
    }
    app.state.settings = null;
    html = top();
    assert.doesNotMatch(html, /Auto-save learned rules:|Manual review settings|data-action="configure"/);
    assert.doesNotMatch(html, /review-settings-menu/);
    assert.match(html, /data-action="refresh"/);
    assert.equal(footer(), "");
});

test("a merged PR moves its comments to review history with their disposition, and Start follow-up posts only the selection", async () => {
    const merged = {
        number: 7, url: "https://github.com/SergeyTeplyakov/Self-Review/pull/7", state: "merged",
        baseRefName: "main", headRefOid: "c0ffee", mergedAt: "2026-01-02T00:00:00Z", closedAt: "2026-01-02T00:00:00Z", mergeCommitOid: "beef",
    };
    const thread = (threadId: string, status: string, body: string, kind = "overview") =>
        ({ threadId, kind, status, messages: [{ messageId: `${threadId}-m`, author: "user", body, createdAt: "2026-01-01" }] });
    const review = reviewFixture({
        currentRevisionId: "r2",
        revisions: [
            { revisionId: "r1", files: 1, additions: 1, deletions: 0, createdAt: "2026-01-01T00:00:00Z" },
            { revisionId: "r2", files: 0, additions: 0, deletions: 0, createdAt: "2026-01-03T00:00:00Z" },
        ],
        git: { branch: "feature", headCommit: "abc", baseCommit: "c0ffee", upstream: null, uncommittedFiles: 0, delivered: { pullRequestNumber: 7, separation: "separated" } },
        threads: [thread("old-open", "active", "Unfixed finding"), thread("old-done", "resolved", "Fixed finding"), thread("new", "active", "Later work")],
        completions: [{ pullRequest: merged, completedAt: "2026-01-02T01:00:00Z", archivedThreadIds: ["old-open", "old-done"], deliveredRevisionId: "r1" }],
    });
    const posts: Array<[string, Record<string, unknown>]> = [];
    const app = await loadApp({
        fetch: async (url: string, options?: { method?: string; body?: string }) => {
            if (options?.method === "POST") {
                posts.push([url, requestBody(options)]);
                return jsonResponse({ threadIds: ["follow"] });
            }
            if (url === "/api/state") {
                return jsonResponse({ review, settings: settingsFixture(), pullRequest: merged, pullRequestStatus: { checkedAt: "2026-01-03T00:00:00Z", error: null, commitsAfterHead: 0 } });
            }
            if (url === "/api/snapshot/r1" || url === "/api/snapshot/r2") return jsonResponse({ revisionId: url.slice(-2), files: [] });
            throw new Error(`unexpected request ${url}`);
        },
    });
    app.run("render = () => {}");
    await app.run("loadState()");
    assert.deepEqual(app.read("state.review.threads.map((t) => t.threadId)"), ["new"], "archived threads leave the active review");
    assert.deepEqual(app.read("state.archived.map((t) => [t.threadId, t.status])"), [["old-open", "active"], ["old-done", "resolved"]]);

    app.run("renderSide()");
    const side = app.node("#side").innerHTML;
    assert.match(side, /data-view="overview"><span class="nav-label"><span class="name">Overview<\/span>.*class="discussion-total"[^>]*>1\/1 discussion<\/span>/, "an archived unresolved comment is not counted as active work");
    assert.match(side, /data-view="history"[^>]*><span class="name">Delivered in PR #7<\/span><\/div>/);
    app.run("renderTop()");
    assert.match(app.node("#top").innerHTML, /PR #7 head<\/span>/);

    let html = app.run("historyView()");
    assert.match(html, /Completed · <a href="https:\/\/github\.com\/SergeyTeplyakov\/Self-Review\/pull\/7"[^>]* data-external-link>PR #7<\/a> merged into main/);
    assert.match(html, /data-thread-id="old-open".*class="badge st-active"[^>]*>Unresolved<\/span>/s);
    assert.match(html, /data-thread-id="old-done".*class="badge st-resolved"[^>]*>Resolved<\/span>/s);
    assert.match(html, /1 was still unresolved/);
    assert.match(html, /data-action="start-follow-up"[^>]* disabled>Start follow-up<\/button>/);
    assert.doesNotMatch(html, /data-thread-id="new"/);
    await settle();
    assert.match(app.run("historyView()"), /The last revision before the merge had no changes/, "the delivered diff loads from the pre-merge revision");

    // A background render rebuilds the history DOM; an expanded, focused delivered file stays that way.
    const key = "r1\napp.ts";
    const before = Object.assign(new MockElement("DETAILS"), { dataset: { historyKey: key }, open: true });
    const rebuilt = Object.assign(new MockElement("DETAILS"), { dataset: { historyKey: key }, open: false });
    let summaryFocused = false;
    rebuilt.querySelector = () => Object.assign(new MockElement("SUMMARY"), { focus: () => { summaryFocused = true; } });
    let renders = 0;
    Object.assign(app.node("#main"), {
        querySelectorAll: (selector: string) => (selector.startsWith("details[data-history-key]") ? (renders++ ? [rebuilt] : [before]) : []),
        contains: () => true,
    });
    app.document.activeElement = Object.assign(new MockElement("SUMMARY"), { closest: () => before });
    app.run("state.view = { type: 'history' }; renderMain()");
    assert.equal(rebuilt.open, true);
    assert.ok(summaryFocused);
    app.document.activeElement = null;
    Object.assign(app.node("#main"), { querySelectorAll: () => [] });

    const checkbox = Object.assign(new MockElement("INPUT"), { dataset: { action: "history-select", thread: "old-open" }, checked: true });
    checkbox.closest = () => checkbox;
    await app.run("onClick")({ target: checkbox });
    html = app.run("historyView()");
    assert.match(html, /data-thread="old-open"[^>]* checked>/);
    assert.match(html, /data-action="start-follow-up"[^>]*>Start follow-up \(1\)<\/button>/);
    assert.doesNotMatch(html, /Start follow-up \(1\)<\/button>.*disabled/s);

    await clicker(app)("start-follow-up");
    assert.deepEqual(posts, [["/api/follow-up", { threadIds: ["old-open"] }]]);
    assert.equal(app.read("state.historySelection.size"), 0);
});

test("the PR header reports open, closed, and unknown states with local work and never claims an unobserved merge", async () => {
    const app = await loadApp();
    const pr = (state: string, extra: Record<string, unknown> = {}) => ({
        number: 9, url: "https://github.com/SergeyTeplyakov/Self-Review/pull/9", state, baseRefName: "main", headRefOid: "c0ffee",
        mergedAt: null, closedAt: null, mergeCommitOid: null, ...extra,
    });
    const pills = (pullRequest: unknown, status: unknown, overrides: Record<string, unknown> = {}, scope = "all") => {
        app.state.review = reviewFixture(overrides);
        Object.assign(app.state, { pullRequest, pullRequestStatus: status });
        return app.read<{ heading: string; localWork: string | null }>(`pullRequestPills(state.review, ${JSON.stringify(scope)})`);
    };
    const ok = (commitsAfterHead: number | null = null) => ({ checkedAt: "2026-01-03T00:00:00Z", error: null, commitsAfterHead });

    let shown = pills(pr("open"), ok(2));
    assert.match(shown.heading, /class="pill pr-link pr-open"[^>]*>PR #9 · Awaiting merge<\/a>/);
    assert.match(shown.localWork ?? "", />Not in PR #9: 2 commits · 3 uncommitted<\/span>/);
    assert.equal(pills(pr("open"), ok(2), {}, "pending").localWork, null, "Pending changes has no PR comparison");
    assert.equal(pills(pr("open"), ok(0), { git: { ...reviewFixture().git, uncommittedFiles: 0 } }).localWork, "", "no local work, no pill");

    shown = pills(pr("closed", { closedAt: "2026-01-02T00:00:00Z" }), ok());
    assert.match(shown.heading, /pr-closed"[^>]*>PR #9 closed without merging<\/a>/);
    assert.equal(shown.localWork, null, "a closed PR leaves the review active");

    shown = pills(pr("open"), { checkedAt: "2026-01-03T00:00:00Z", error: "gh: not logged in", commitsAfterHead: null });
    assert.match(shown.heading, /pr-stale warn"[^>]*title="Last known state: open\. Could not check the pull request on GitHub: gh: not logged in Last successful check: [^"]+"[^>]*>PR #9 · status may be stale<\/a>/);
    shown = pills(null, { checkedAt: null, error: "gh: not found", commitsAfterHead: null });
    assert.match(shown.heading, /<span class="pill muted pr-stale" title="[^"]*No successful check yet\.">PR status unknown<\/span>/);
    assert.doesNotMatch(shown.heading, /Completed/, "a failed lookup never reports a merge");
    assert.equal(pills(null, ok()).heading, "", "no PR, no pill");
});

test("the first-use banner offers manual saving or auto-save, with the old dismissal still supported", async () => {
    const app = await loadApp();
    const banner = (settings: RuntimeState["settings"]) => {
        app.state.settings = settings;
        app.run("renderBanner()");
        return app.node("#banner");
    };
    assert.equal(banner(null).hidden, true);
    assert.equal(banner(settingsFixture({ configured: true })).hidden, true);
    assert.equal(banner(settingsFixture({ dismissed: true })).hidden, true);
    assert.equal(app.node("#banner").innerHTML, "");

    const shown = banner(settingsFixture({ repoName: "<img src=x>", autoSaveLearnedRules: true }));
    assert.equal(shown.hidden, false);
    assert.match(shown.innerHTML, /Auto-save learned rules is on for &lt;img src=x&gt;/);
    assert.doesNotMatch(shown.innerHTML, /<img/);
    assert.match(shown.innerHTML, /data-action="learning-set" data-enabled="false">Save manually</);
    assert.match(shown.innerHTML, /data-action="learning-set" data-enabled="true" class="primary">Keep auto-save on</);
    assert.match(shown.innerHTML, /data-action="learning-dismiss"[^>]*>Dismiss</);
});

test("the Configure dialog is an accessible modal respecting an opt-out and locks while saving", async () => {
    const app = await loadApp();
    assert.equal(app.run("dialogHtml()"), "", "closed by default");
    app.state.settings = settingsFixture({ repoName: "Org/Repo <x>", configured: true });
    app.state.dialog = {
        autoSaveLearnedRules: false, delivery: "batch",
        instructionMappings: [{ pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: true }],
        saving: false, error: "",
    };
    const html = app.run("dialogHtml()");
    assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-desc"/);
    assert.match(html, /<h2 id="dialog-title">Review settings<\/h2>/);
    assert.match(html, /<p id="dialog-desc" class="muted">Settings for Org\/Repo &lt;x&gt;\. /);
    assert.match(html, /<legend>Guidelines<\/legend><label><input type="checkbox" name="autoSaveLearnedRules"> Auto-save learned rules<\/label>/);
    assert.match(html, /When off, review and save proposed guidelines yourself\./);
    assert.match(html, /Repository instruction destinations/);
    assert.match(html, /name="mapping-prefix" data-index="0" value="src\/Area"/);
    assert.match(html, /name="mapping-split" data-index="0" checked/);
    assert.deepEqual(
        [...html.matchAll(/<input type="radio" name="delivery" value="(\w+)"( checked)?>/g)].map((m) => [m[1], Boolean(m[2])]),
        [["immediate", false], ["batch", true], ["ask", false]],
    );
    assert.match(html, /<span class="choice-title">Ask for each review<\/span>/);
    assert.doesNotMatch(html, /role="alert"|\sdisabled[\s>]/);
    assert.match(html, /data-action="dialog-save">Save<\/button>/);

    app.state.dialog = { autoSaveLearnedRules: true, instructionMappings: [], saving: true, error: "Could not save <b>" };
    const busy = app.run("dialogHtml()");
    assert.match(busy, /<div class="modal-error" role="alert">Could not save &lt;b&gt;<\/div>/);
    assert.match(busy, /data-action="dialog-cancel" disabled>/);
    assert.match(busy, /data-action="dialog-save" disabled>Saving…<\/button>/);
    assert.match(busy, /name="autoSaveLearnedRules" checked/);

    app.state.settings = settingsFixture({ repoName: undefined });
    assert.match(app.run("dialogHtml()"), /Settings for this repository\./);
});

test("a verified inferred rule shows its actual destination and an optional mapping change", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture({ autoSaveLearnedRules: true });
    app.state.review = reviewFixture({ lessons: [{
        lessonId: "l", threadId: "t", messageId: "m", scope: "repo", rule: "Guard inputs.", status: "saved",
        reviewedPath: "src/core/Rules.cs", savedTo: "src/.github/copilot-instructions.md",
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs", instructionRoot: "unverified" },
        inferredMapping: { pathPrefix: "src", instructionRoot: "src" }, createdAt: "2026-01-01T00:00:00Z",
    }] });
    const html = renderMessage(app, { messageId: "m", author: "agent", body: "Done", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["l"] });
    assert.match(html, /Generalization:.*Guard inputs\..*Saved to <code>src\/\.github\/copilot-instructions\.md/);
    assert.match(html, /data-move-from="src\/\.github\/copilot-instructions\.md"/);
    assert.match(html, /Suggest a different mapping if needed/);
    assert.match(html, /name="instructionRoot" value="src"/);
    assert.match(html, /value="general" selected/);
    assert.doesNotMatch(html, /unverified|Confirm destination and save guideline/);
});

test("repository guideline proposals show an editable mapping and destination preview", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture({
        instructionMappings: [{ pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: true }],
    });
    app.state.review = reviewFixture({
        lessons: [{
            lessonId: "lesson/route", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const html = renderMessage(app, { messageId: "m", author: "agent", body: "Done", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/route"] });
    assert.match(html, /Reviewed file: <code>src\/Area\/Rules\.cs<\/code>/);
    assert.match(html, /name="pathPrefix" value="src\/Area"/);
    assert.match(html, /name="instructionRoot" value="src\/Area"/);
    assert.match(html, /name="destinationKind"><option value="language" selected>/);
    assert.match(html, /Actual destination: <code data-destination-preview>Resolving actual destination…<\/code>/);
    assert.match(html, /Confirm destination and save guideline/);
});

test("legacy repository proposals infer language from their recovered reviewed path", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({
        threads: [{
            threadId: "t1", kind: "line",
            location: { path: "src/Area/Rules.cs" }, anchor: null, status: "active", messages: [],
        }],
        lessons: [{
            lessonId: "lesson/legacy", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", savedTo: null, createdAt: "2026-01-01T00:00:00Z",
        }],
    });

    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/legacy"],
    });
    assert.match(html, /Reviewed file: <code>src\/Area\/Rules\.cs<\/code>/);
    assert.match(html, /name="destinationKind"><option value="language" selected>/);
    assert.match(html, /name="applyTo" value="\*\*\/\*\.cs"/);
});

test("legacy Go proposals infer a language-specific destination", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({
        threads: [{
            threadId: "t-go", kind: "line",
            location: { path: "src/Area/check.go" }, anchor: null, status: "active", messages: [],
        }],
        lessons: [{
            lessonId: "lesson/go", threadId: "t-go", scope: "repo", rule: "Keep errors explicit.",
            status: "proposed", savedTo: null, createdAt: "2026-01-01T00:00:00Z",
        }],
    });

    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/go"],
    });
    assert.match(html, /name="destinationKind"><option value="language" selected>/);
    assert.match(html, /name="language" value="go"/);
    assert.match(html, /name="applyTo" value="\*\*\/\*\.go"/);
});

test("overview proposals retain the configured repository-root mapping", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture({
        instructionMappings: [{ pathPrefix: "", instructionRoot: "src/Area", splitLanguageSpecific: false }],
    });
    app.state.review = reviewFixture({
        threads: [{ threadId: "overview", kind: "overview", location: null, anchor: null, status: "active", messages: [] }],
        lessons: [{
            lessonId: "lesson/overview", threadId: "overview", scope: "repo", rule: "Keep pull requests focused.",
            status: "proposed", savedTo: null, createdAt: "2026-01-01T00:00:00Z",
        }],
    });

    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/overview"],
    });
    assert.match(html, /name="pathPrefix" value=""/);
    assert.match(html, /name="instructionRoot" value="src\/Area"/);
    assert.doesNotMatch(html, /name="splitLanguageSpecific" checked/);
});

test("destination mapping selection follows the provider's path case policy", async () => {
    const app = await loadApp();
    const root = { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true };
    const specific = { pathPrefix: "src/Foo", instructionRoot: "docs/Foo", splitLanguageSpecific: false };
    app.state.settings = settingsFixture({ instructionMappings: [root, specific], pathCaseSensitive: true });
    assert.equal(app.read<{ pathPrefix: string } | undefined>('mappingForPath("src/foo/Rules.cs")')?.pathPrefix, "");
    assert.equal(app.read<{ pathPrefix: string } | undefined>('mappingForPath("src/Foo/Rules.cs")')?.pathPrefix, "src/Foo");

    app.state.settings = settingsFixture({ instructionMappings: [root, specific], pathCaseSensitive: false });
    assert.equal(app.read<{ pathPrefix: string } | undefined>('mappingForPath("src/foo/Rules.cs")')?.pathPrefix, "src/Foo");
});

test("destination edits and expanded state survive a main-content rerender", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture();
    app.state.review = reviewFixture({
        lessons: [{
            lessonId: "lesson/draft", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "src/Area", false], ["instructionRoot", "docs/Area", false],
        ["splitLanguageSpecific", "", false], ["destinationKind", "language", false],
        ["language", "go", false], ["applyTo", "**/*.go", false],
    ] as const) {
        const field = new MockElement(name === "destinationKind" ? "SELECT" : "INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const details = Object.assign(new MockElement("DETAILS"), { open: true });
    const signature = JSON.stringify(["Use typed guards.", "repo", "src/Area/Rules.cs"]);
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/draft", lessonMessage: "m", lessonSignature: signature, destinationEdited: "true" },
        querySelector: (selector: string) => selector === "details.lesson-destination"
            ? details
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const main = Object.assign(new MockElement(), { querySelectorAll: () => [form] });

    app.run<(main: MockElement) => void>("captureDestinationFormDrafts")(main);
    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/draft"],
    });
    assert.match(html, /<details class="lesson-destination" open>/);
    assert.match(html, /name="instructionRoot" value="docs\/Area"/);
    assert.match(html, /name="language" value="go"/);
    assert.match(html, /name="applyTo" value="\*\*\/\*\.go"/);
    assert.doesNotMatch(html, /name="splitLanguageSpecific" checked/);
});

test("browser destination suggestions recognize TypeScript module extensions", async () => {
    const app = await loadApp();
    for (const extension of ["mts", "cts"]) {
        const destination = app.run<{ kind: string; language?: string; applyTo?: string }>(
            `suggestedDestination({ reviewedPath: "src/Rules.${extension}" })`,
        );
        assert.deepEqual(
            { kind: destination.kind, language: destination.language, applyTo: destination.applyTo },
            { kind: "language", language: "typescript", applyTo: `**/*.${extension}` },
        );
    }
});

test("untouched proposal destinations follow Configure mapping updates", async () => {
    const app = await loadApp();
    const oldMapping = { pathPrefix: "src/Area", instructionRoot: "old/Area", splitLanguageSpecific: true };
    const newMapping = { pathPrefix: "src/Area", instructionRoot: "new/Area", splitLanguageSpecific: false };
    app.state.settings = settingsFixture({ instructionMappings: [oldMapping] });
    app.state.review = reviewFixture({
        lessons: [{
            lessonId: "lesson/untouched", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", oldMapping.pathPrefix, false], ["instructionRoot", oldMapping.instructionRoot, false],
        ["splitLanguageSpecific", "", oldMapping.splitLanguageSpecific], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement(name === "destinationKind" ? "SELECT" : "INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const details = Object.assign(new MockElement("DETAILS"), { open: true });
    const signature = JSON.stringify(["Use typed guards.", "repo", "src/Area/Rules.cs"]);
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/untouched", lessonMessage: "m", lessonSignature: signature },
        querySelector: (selector: string) => selector === "details.lesson-destination"
            ? details
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const main = Object.assign(new MockElement(), { querySelectorAll: () => [form] });

    app.state.settings = settingsFixture({ instructionMappings: [newMapping] });
    app.run<(main: MockElement) => void>("captureDestinationFormDrafts")(main);
    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/untouched"],
    });

    assert.match(html, /<details class="lesson-destination" open>/, "expanded state survives the rerender");
    assert.match(html, /name="pathPrefix" value="src\/Area"/);
    assert.match(html, /name="instructionRoot" value="new\/Area"/, "the current mapping replaces the untouched old default");
    assert.doesNotMatch(html, /name="instructionRoot" value="old\/Area"/);
    assert.doesNotMatch(html, /name="splitLanguageSpecific" checked/, "the current split setting replaces the untouched old default");
});

test("duplicate proposal cards keep destination edits separate", async () => {
    const app = await loadApp();
    app.state.settings = settingsFixture({
        instructionMappings: [{ pathPrefix: "src/Area", instructionRoot: "configured/Area", splitLanguageSpecific: true }],
    });
    app.state.review = reviewFixture({
        lessons: [{
            lessonId: "lesson/shared", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const signature = JSON.stringify(["Use typed guards.", "repo", "src/Area/Rules.cs"]);
    const createForm = (messageId: string, instructionRoot: string, detailsOpen: boolean) => {
        const fields = new Map<string, MockElement>();
        for (const [name, value, checked] of [
            ["pathPrefix", "src/Area", false], ["instructionRoot", instructionRoot, false],
            ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
            ["language", "csharp", false], ["applyTo", "**/*.cs", false],
        ] as const) {
            const field = new MockElement(name === "destinationKind" ? "SELECT" : "INPUT");
            Object.assign(field, { name, value, checked });
            fields.set(name, field);
        }
        const details = Object.assign(new MockElement("DETAILS"), { open: detailsOpen });
        const form = Object.assign(new MockElement(), {
            dataset: { lessonForm: "lesson/shared", lessonMessage: messageId, lessonSignature: signature },
            querySelector: (selector: string) => selector === "details.lesson-destination"
                ? details
                : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
        });
        const root = fields.get("instructionRoot");
        assert.ok(root);
        root.closest = (selector: string) => selector === "[data-lesson-form]" ? form : null;
        return { form, root };
    };
    const edited = createForm("m1", "edited/Area", true);
    const untouched = createForm("m2", "configured/Area", false);
    const firstMessage = {
        messageId: "m1", author: "agent", body: "Original proposal.", createdAt: "2026-01-02T00:00:00Z",
        lessonIds: ["lesson/shared"],
    };
    const secondMessage = {
        messageId: "m2", author: "agent", body: "Refined proposal.", createdAt: "2026-01-03T00:00:00Z",
        lessonIds: ["lesson/shared"],
    };
    assert.match(renderMessage(app, firstMessage), /data-lesson-message="m1"/);
    assert.match(renderMessage(app, secondMessage), /data-lesson-message="m2"/);

    app.run("onInput")({ target: edited.root });
    const main = Object.assign(new MockElement(), { querySelectorAll: () => [edited.form, untouched.form] });
    app.run<(main: MockElement) => void>("captureDestinationFormDrafts")(main);

    const firstHtml = renderMessage(app, firstMessage);
    const secondHtml = renderMessage(app, secondMessage);
    assert.match(firstHtml, /name="instructionRoot" value="edited\/Area"/);
    assert.match(firstHtml, /<details class="lesson-destination" open>/);
    assert.match(firstHtml, /data-destination-edited="true"/);
    assert.match(secondHtml, /name="instructionRoot" value="configured\/Area"/);
    assert.doesNotMatch(secondHtml, /data-destination-edited="true"/);
});

test("repository destination preview displays the provider-resolved file", async () => {
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse({ savedTo: "src/Area/.github/instructions/csharp-documentation.instructions.md", needsConfirmation: false });
    } });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "src/Area", false], ["instructionRoot", "src/Area", false],
        ["splitLanguageSpecific", "", false], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/route" },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });

    const resolve = app.run<(form: MockElement) => Promise<{ savedTo: string; needsConfirmation: boolean } | null>>("updateDestinationPreview");
    const result = await resolve(form);
    assert.equal(result?.savedTo, "src/Area/.github/instructions/csharp-documentation.instructions.md");
    assert.equal(result?.needsConfirmation, false);
    assert.equal(preview.textContent, "src/Area/.github/instructions/csharp-documentation.instructions.md");
    assert.deepEqual(calls, [["POST", "/api/lessons/lesson%2Froute/destination", {
        mapping: { pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: false },
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    }]]);
});

test("an older A preview cannot overwrite the latest result after A-to-B-to-A edits", async () => {
    const responses: Array<(value: unknown) => void> = [];
    const app = await loadApp({ fetch: () => new Promise((resolve) => responses.push(resolve)) });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "", false], ["instructionRoot", "", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/race" },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const resolve = app.run<(form: MockElement) => Promise<{ savedTo: string; needsConfirmation: boolean } | null>>("updateDestinationPreview");

    const first = resolve(form);
    fields.get("applyTo")!.value = "**/*.ts";
    const second = resolve(form);
    fields.get("applyTo")!.value = "**/*.cs";
    const latest = resolve(form);
    responses[2](jsonResponse({ savedTo: "latest-A.md", needsConfirmation: false }));
    await latest;
    responses[0](jsonResponse({ savedTo: "stale-A.md", needsConfirmation: false }));
    await first;
    responses[1](jsonResponse({ savedTo: "B.md", needsConfirmation: false }));
    await second;

    assert.equal(preview.textContent, "latest-A.md");
});

test("a failed destination preview can be retried on the same form", async () => {
    let attempts = 0;
    const app = await loadApp({ fetch: async () => {
        attempts++;
        if (attempts === 1) throw new Error("offline");
        return jsonResponse({ savedTo: ".github/instructions/csharp.instructions.md", needsConfirmation: true });
    } });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "", false], ["instructionRoot", "", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/retry" },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const resolve = app.run<(form: MockElement) => Promise<{ savedTo: string; needsConfirmation: boolean } | null>>("updateDestinationPreview");

    assert.equal(await resolve(form), null);
    const retried = await resolve(form);
    assert.equal(retried?.savedTo, ".github/instructions/csharp.instructions.md");
    assert.equal(retried?.needsConfirmation, true);
    assert.equal(attempts, 2);
    assert.equal(preview.textContent, ".github/instructions/csharp.instructions.md (new file; confirmation required)");
});

test("saving during destination resolution only refreshes the preview", async () => {
    let resolveFetch!: (value: unknown) => void;
    const response = new Promise<unknown>((resolve) => { resolveFetch = resolve; });
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return response;
    } });
    app.state.review = reviewFixture({
        lessons: [{
            lessonId: "lesson/pending", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", savedTo: null, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "", false], ["instructionRoot", "", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const form = Object.assign(new MockElement(), {
        dataset: { lessonForm: "lesson/pending" },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const button = new MockElement("BUTTON");
    button.dataset = { action: "save-lesson", lesson: "lesson/pending" };
    button.closest = (selector: string) => selector === "[data-lesson-form]" ? form : button;

    const saving = app.run("onClick")({ target: button });
    resolveFetch(jsonResponse({ savedTo: ".github/instructions/csharp.instructions.md", needsConfirmation: true }));
    await saving;

    assert.equal(calls.length, 1, "the only request is the destination preview");
    assert.equal(calls[0][1], "/api/lessons/lesson%2Fpending/destination");
    assert.equal(preview.textContent, ".github/instructions/csharp.instructions.md (new file; confirmation required)");
});

test("saving unrelated Configure settings omits an unchanged mapping snapshot", async () => {
    const original = [{ pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: true }];
    const concurrent = { pathPrefix: "src/Other", instructionRoot: "src/Other", splitLanguageSpecific: false };
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse(settingsFixture({
            delivery: "batch", instructionMappings: [...original, concurrent], pathCaseSensitive: true,
        }));
    } });
    app.state.settings = settingsFixture({ instructionMappings: original, pathCaseSensitive: true });
    app.run("openConfigure()");
    if (!app.state.dialog) throw new Error("Configure dialog did not open.");
    app.state.dialog.delivery = "batch";

    await app.run<Promise<void>>("saveConfigure()");

    assert.deepEqual(calls, [["POST", "/api/settings", { autoSaveLearnedRules: false, delivery: "batch" }]]);
    assert.deepEqual(app.read("state.settings.instructionMappings"), [...original, concurrent]);
});

test("Configure saves instruction mappings and comment concurrency together", async () => {
    const original = [{ pathPrefix: "src/Area", instructionRoot: "src/Area", splitLanguageSpecific: true }];
    const edited = [{ ...original[0], instructionRoot: "" }];
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse(settingsFixture({ instructionMappings: edited, commentConcurrency: 4 }));
    } });
    app.state.settings = settingsFixture({ instructionMappings: original, commentConcurrency: 2 });
    app.run("openConfigure()");
    if (!app.state.dialog) throw new Error("Configure dialog did not open.");
    assert.equal(app.state.dialog.commentConcurrency, 2);
    app.state.dialog.instructionMappings = edited;
    app.state.dialog.commentConcurrency = 4;

    await app.run<Promise<void>>("saveConfigure()");

    assert.deepEqual(calls, [["POST", "/api/settings", {
        autoSaveLearnedRules: false, delivery: "immediate", commentConcurrency: 4,
        instructionMappings: edited, expectedInstructionMappings: original,
    }]]);
    assert.deepEqual(app.read("state.settings.instructionMappings"), edited);
    assert.equal(app.read("state.settings.commentConcurrency"), 4);
});

test("repository save submits the rendered rule even if the review reloads during preview", async () => {
    let resolvePreview!: (value: unknown) => void;
    const previewResponse = new Promise<unknown>((resolve) => { resolvePreview = resolve; });
    const calls: CapturedPost[] = [];
    const nextReview = reviewFixture({
        lessons: [{
            lessonId: "lesson/clicked", threadId: "t1", scope: "repo", rule: "Revised rule.",
            status: "proposed", reviewedPath: "src/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        if (url.endsWith("/destination")) return previewResponse;
        if (url.endsWith("/save")) return jsonResponse({ status: "saved" });
        if (url === "/api/state") return jsonResponse({ review: nextReview, settings: settingsFixture() });
        if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
        throw new Error(`Unexpected request: ${url}`);
    } });
    const originalReview = reviewFixture({
        lessons: [{
            lessonId: "lesson/clicked", threadId: "t1", scope: "repo", rule: "Original rule.",
            status: "proposed", reviewedPath: "src/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    app.state.review = originalReview;
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "", false], ["instructionRoot", "", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const proposal = {
        mapping: { pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true },
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    };
    const form = Object.assign(new MockElement(), {
        dataset: {
            lessonForm: "lesson/clicked", rule: "Original rule.", scope: "repo",
            destinationPreviewState: "ready", destinationPreviewKey: JSON.stringify(proposal),
        },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const button = Object.assign(new MockElement("BUTTON"), {
        dataset: { action: "save-lesson", lesson: "lesson/clicked" },
    });
    button.closest = (selector: string) => selector === "[data-lesson-form]" ? form : button;

    const saving = app.run("onClick")({ target: button });
    (originalReview.lessons as Array<{ rule: string }>)[0].rule = "Revised rule.";
    resolvePreview(jsonResponse({ savedTo: ".github/instructions/csharp.instructions.md", needsConfirmation: false }));
    await saving;

    const saved = calls.find(([, url]) => typeof url === "string" && url.endsWith("/save"));
    assert.ok(saved);
    assert.equal((saved[2] as { rule: string }).rule, "Original rule.");
    assert.equal((saved[2] as { scope: string }).scope, "repo");
});

test("a failed repository save refreshes the destination before allowing another attempt", async () => {
    const oldDestination = ".github/instructions/csharp.instructions.md";
    const newDestination = "src/Rules/.github/instructions/csharp.instructions.md";
    let previews = 0;
    const requestOrder: string[] = [];
    const saves: Record<string, unknown>[] = [];
    const review = reviewFixture({
        lessons: [{
            lessonId: "lesson/clicked", threadId: "t1", scope: "repo", rule: "Keep pull requests focused.",
            status: "proposed", reviewedPath: "src/Rules/Analyzer.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const app = await loadApp({ fetch: async (url, init) => {
        if (url.endsWith("/destination")) {
            previews++;
            requestOrder.push("destination");
            return jsonResponse({
                savedTo: previews === 1 ? oldDestination : newDestination,
                needsConfirmation: false,
            });
        }
        if (url.endsWith("/save")) {
            requestOrder.push("save");
            saves.push(requestBody(init));
            if (saves.length === 1) {
                return jsonResponse({
                    error: {
                        message: `The instruction destination changed to ${newDestination}. Review and confirm the updated destination.`,
                    },
                }, 409);
            }
            return jsonResponse({ status: "saved" });
        }
        if (url === "/api/state") return jsonResponse({ review, settings: settingsFixture() });
        if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
        throw new Error(`Unexpected request: ${url}`);
    } });
    app.state.review = review;
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "src/Rules", false], ["instructionRoot", "src/Rules", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement("INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const preview = new MockElement();
    const proposal = {
        mapping: { pathPrefix: "src/Rules", instructionRoot: "src/Rules", splitLanguageSpecific: true },
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    };
    const form = Object.assign(new MockElement(), {
        dataset: {
            lessonForm: "lesson/clicked", rule: "Keep pull requests focused.", scope: "repo",
            destinationPreviewState: "ready", destinationPreviewKey: JSON.stringify(proposal),
        },
        querySelector: (selector: string) => selector === "[data-destination-preview]"
            ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    const button = Object.assign(new MockElement("BUTTON"), {
        dataset: { action: "save-lesson", lesson: "lesson/clicked" },
    });
    button.closest = (selector: string) => selector === "[data-lesson-form]" ? form : button;

    await app.run("onClick")({ target: button });

    assert.equal(previews, 2, "the failed save triggers a fresh destination request");
    assert.equal(saves.length, 1, "the refreshed destination still requires another confirmation");
    assert.equal(preview.textContent, newDestination);
    assert.equal(saves[0].expectedSavedTo, oldDestination);
    assert.equal(form.dataset.destinationPreviewKey, JSON.stringify(proposal));

    await app.run("onClick")({ target: button });

    assert.deepEqual(requestOrder.slice(0, 4), ["destination", "save", "destination", "save"]);
    assert.equal(saves.length, 2);
    assert.equal(saves[1].expectedSavedTo, newDestination);
    assert.equal(saves[1].rule, "Keep pull requests focused.");
    assert.equal(saves[1].scope, "repo");
});

test("a save conflict discards a destination edit made against mappings that changed since", async () => {
    const oldMapping = { pathPrefix: "src/Area", instructionRoot: "old/Area", splitLanguageSpecific: true };
    const newMapping = { pathPrefix: "src/Area", instructionRoot: "new/Area", splitLanguageSpecific: true };
    const saves: Record<string, unknown>[] = [];
    const review = reviewFixture({
        lessons: [{
            lessonId: "lesson/stale", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const app = await loadApp({ fetch: async (url, init) => {
        if (url.endsWith("/destination")) return jsonResponse({ savedTo: "edited/Area/.github/instructions/csharp.instructions.md", needsConfirmation: false });
        if (url.endsWith("/save")) {
            saves.push(requestBody(init));
            return jsonResponse({ error: { message: "Repository instruction mappings changed after this guideline was shown." } }, 409);
        }
        if (url === "/api/state") return jsonResponse({ review, settings: settingsFixture({ instructionMappings: [newMapping] }) });
        if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
        throw new Error(`Unexpected request: ${url}`);
    } });
    app.state.settings = settingsFixture({ instructionMappings: [oldMapping] });
    app.state.review = review;
    app.run("renderRuler = () => {}");
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "src/Area", false], ["instructionRoot", "edited/Area", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement(name === "destinationKind" ? "SELECT" : "INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const details = Object.assign(new MockElement("DETAILS"), { open: true });
    const preview = new MockElement();
    const proposal = {
        mapping: { pathPrefix: "src/Area", instructionRoot: "edited/Area", splitLanguageSpecific: true },
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    };
    const signature = JSON.stringify(["Use typed guards.", "repo", "src/Area/Rules.cs"]);
    const form = Object.assign(new MockElement(), {
        dataset: {
            lessonForm: "lesson/stale", lessonMessage: "m", lessonSignature: signature, destinationEdited: "true" as string | undefined,
            expectedMappings: JSON.stringify([oldMapping]), rule: "Use typed guards.", scope: "repo",
            destinationPreviewState: "ready", destinationPreviewKey: JSON.stringify(proposal),
        },
        querySelector: (selector: string) => selector === "details.lesson-destination"
            ? details
            : selector === "[data-destination-preview]" ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    app.run<(main: MockElement) => void>("captureDestinationFormDrafts")(Object.assign(new MockElement(), { querySelectorAll: () => [form] }));
    app.document.querySelectorAll = (selector: string) => selector === "#main [data-lesson-form]" ? [form] : [];
    const button = Object.assign(new MockElement("BUTTON"), { dataset: { action: "save-lesson", lesson: "lesson/stale" } });
    button.closest = (selector: string) => selector === "[data-lesson-form]" ? form : button;

    await app.run("onClick")({ target: button });

    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].expectedInstructionMappings, [oldMapping], "the save carries the mappings the card was edited against");
    assert.deepEqual(saves[0].mapping, proposal.mapping);
    assert.equal(form.dataset.destinationEdited, undefined);
    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/stale"],
    });
    assert.match(html, /name="instructionRoot" value="new\/Area"/, "the card shows the current stored mapping");
    assert.doesNotMatch(html, /data-destination-edited="true"/);
    assert.ok(html.includes(`data-expected-mappings="${JSON.stringify([newMapping]).replace(/"/g, "&quot;")}"`), "the next save is checked against the current mappings");
});

test("a save conflict on an untouched card shows the current stored mapping before the next attempt", async () => {
    const oldMapping = { pathPrefix: "src/Area", instructionRoot: "old/Area", splitLanguageSpecific: true };
    const newMapping = { pathPrefix: "src/Area", instructionRoot: "new/Area", splitLanguageSpecific: true };
    const saves: Record<string, unknown>[] = [];
    const review = reviewFixture({
        lessons: [{
            lessonId: "lesson/untouched", threadId: "t1", scope: "repo", rule: "Use typed guards.",
            status: "proposed", reviewedPath: "src/Area/Rules.cs",
            destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" }, createdAt: "2026-01-01T00:00:00Z",
        }],
    });
    const app = await loadApp({ fetch: async (url, init) => {
        if (url.endsWith("/destination")) return jsonResponse({ savedTo: "old/Area/.github/instructions/csharp.instructions.md", needsConfirmation: false });
        if (url.endsWith("/save")) {
            saves.push(requestBody(init));
            return jsonResponse({ error: { message: "Repository instruction mappings changed after this guideline was shown." } }, 409);
        }
        if (url === "/api/state") return jsonResponse({ review, settings: settingsFixture({ instructionMappings: [newMapping] }) });
        if (url === "/api/snapshot/r1") return jsonResponse({ revisionId: "r1", files: [] });
        throw new Error(`Unexpected request: ${url}`);
    } });
    app.state.settings = settingsFixture({ instructionMappings: [oldMapping] });
    app.state.review = review;
    app.run("renderRuler = () => {}");
    const fields = new Map<string, MockElement>();
    for (const [name, value, checked] of [
        ["pathPrefix", "src/Area", false], ["instructionRoot", "old/Area", false],
        ["splitLanguageSpecific", "", true], ["destinationKind", "language", false],
        ["language", "csharp", false], ["applyTo", "**/*.cs", false],
    ] as const) {
        const field = new MockElement(name === "destinationKind" ? "SELECT" : "INPUT");
        Object.assign(field, { name, value, checked });
        fields.set(name, field);
    }
    const details = Object.assign(new MockElement("DETAILS"), { open: true });
    const preview = new MockElement();
    const proposal = {
        mapping: oldMapping,
        destination: { kind: "language", language: "csharp", applyTo: "**/*.cs" },
    };
    const form = Object.assign(new MockElement(), {
        dataset: {
            lessonForm: "lesson/untouched", lessonMessage: "m",
            lessonSignature: JSON.stringify(["Use typed guards.", "repo", "src/Area/Rules.cs"]),
            expectedMappings: JSON.stringify([oldMapping]), rule: "Use typed guards.", scope: "repo",
            destinationPreviewState: "ready", destinationPreviewKey: JSON.stringify(proposal),
        },
        querySelector: (selector: string) => selector === "details.lesson-destination"
            ? details
            : selector === "[data-destination-preview]" ? preview
            : fields.get(selector.match(/name="([^"]+)"/)?.[1] ?? "") ?? null,
    });
    app.run<(main: MockElement) => void>("captureDestinationFormDrafts")(Object.assign(new MockElement(), { querySelectorAll: () => [form] }));
    app.document.querySelectorAll = (selector: string) => selector === "#main [data-lesson-form]" ? [form] : [];
    const button = Object.assign(new MockElement("BUTTON"), { dataset: { action: "save-lesson", lesson: "lesson/untouched" } });
    button.closest = (selector: string) => selector === "[data-lesson-form]" ? form : button;

    await app.run("onClick")({ target: button });

    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].expectedInstructionMappings, [oldMapping]);
    const html = renderMessage(app, {
        messageId: "m", author: "agent", body: "Learned rule", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/untouched"],
    });
    assert.match(html, /name="instructionRoot" value="new\/Area"/, "the card shows the current stored mapping");
    assert.ok(html.includes(`data-expected-mappings="${JSON.stringify([newMapping]).replace(/"/g, "&quot;")}"`), "the next save is checked against the current mappings");
});

test("the Configure dialog opens on the saved mode, keeps the page inert behind it, traps Tab, and closes on Escape", async () => {
    const app = await loadApp();
    let prevented = 0;
    const press = (event: { key?: string; shiftKey?: boolean }) => app.run("onKeyDown")({ preventDefault: () => prevented++, ...event });
    app.state.review = reviewFixture();

    app.state.settings = null;
    app.run("openConfigure()");
    assert.equal(app.state.dialog, null, "there is nothing to configure until the server reports the settings");
    app.state.settings = settingsFixture({ configured: true });
    app.run("openConfigure()");
    assert.equal(dialog(app).autoSaveLearnedRules, false, "the explicit opt-out is preserved");
    assert.doesNotMatch(app.node("#dialog").innerHTML, /name="autoSaveLearnedRules" checked/);
    await clicker(app)("dialog-cancel");

    app.state.settings = settingsFixture({ autoSaveLearnedRules: true, configured: true });

    app.run("openConfigure()");
    assert.equal(dialog(app).autoSaveLearnedRules, true);
    assert.match(app.node("#dialog").innerHTML, /name="autoSaveLearnedRules" checked/);
    for (const id of ["#top", "#banner", "#layout", "#review-status-slot"]) assert.equal(app.node(id).inert, true, id);
    assert.equal(app.focused.at(-1), '#dialog input[name="autoSaveLearnedRules"]');
    const opened = app.state.dialog;
    app.run("openConfigure()");
    assert.equal(app.state.dialog, opened, "opening twice keeps the first dialog");

    await app.run("onChange")({ target: Object.assign(new MockElement("INPUT"), { name: "autoSaveLearnedRules", checked: false }) });
    assert.equal(dialog(app).autoSaveLearnedRules, false);
    assert.equal(app.state.settings.autoSaveLearnedRules, true, "the choice is only a draft until Save");

    const focus: string[] = [];
    const deliveryRadios: MockFocusable[] = [
        Object.assign(new MockElement("INPUT"), { checked: false, name: "delivery" }),
        Object.assign(new MockElement("INPUT"), { checked: true, name: "delivery", focus: () => focus.push("radio") }),
        Object.assign(new MockElement("INPUT"), { checked: false, name: "delivery" }),
    ];
    const autoSaveCheckbox = Object.assign(new MockElement("INPUT"), { checked: true, name: "autoSaveLearnedRules", focus: () => focus.push("checkbox") });
    const buttons: MockFocusable[] = [
        Object.assign(new MockElement("BUTTON"), { focus: () => focus.push("cancel") }),
        Object.assign(new MockElement("BUTTON"), { focus: () => focus.push("save") }),
    ];
    const querySelector = app.document.querySelector;
    app.document.querySelector = (selector: string) => (selector.includes("autoSaveLearnedRules") ? autoSaveCheckbox : querySelector(selector));
    app.document.querySelectorAll = (selector: string) => selector === '#dialog input[name="delivery"]'
        ? deliveryRadios
        : selector.includes("#dialog input:not([disabled])") ? [autoSaveCheckbox, ...deliveryRadios.slice(0, 1), ...buttons] : buttons;
    app.document.activeElement = buttons[1];
    press({ key: "Tab", shiftKey: false });
    app.document.activeElement = autoSaveCheckbox;
    press({ key: "Tab", shiftKey: true });
    app.document.activeElement = buttons[0];
    press({ key: "Tab", shiftKey: false });
    assert.deepEqual(focus, ["checkbox", "save"], "Tab wraps from the last stop to the checkbox, and Shift+Tab from the checkbox to the last");
    assert.equal(prevented, 2, "Tab between the stops is left to the browser");

    press({ key: "Escape" });
    assert.equal(app.state.dialog, null);
    assert.equal(prevented, 3);
    assert.equal(app.node("#dialog").innerHTML, "");
    for (const id of ["#top", "#banner", "#layout", "#review-status-slot"]) assert.equal(app.node(id).inert, false, id);
    assert.equal(app.focused.at(-1), '[data-action="configure"]', "focus returns to the button that opened the dialog");

    app.run("openConfigure()");
    dialog(app).saving = true;
    press({ key: "Escape" });
    assert.notEqual(app.state.dialog, null, "a save in flight cannot be dismissed");
});

test("the banner, Configure checkbox, and dismissal persist auto-save settings and report failures", async () => {
    const posts: CapturedPost[] = [];
    let settings: ReturnType<typeof settingsFixture> | undefined = settingsFixture();
    let failure: string | null = null;
    const fetch = async (url: string, init?: { method?: string; body?: string }) => {
        const body = requestBody(init);
        posts.push([init?.method ?? "", url, body]);
        if (failure) return jsonResponse({ error: { message: failure } }, 500);
        settings = {
            ...(settings ?? settingsFixture()),
            ...(typeof body.autoSaveLearnedRules === "boolean" ? { autoSaveLearnedRules: body.autoSaveLearnedRules, configured: true } : {}),
            ...(typeof body.delivery === "string" ? { delivery: body.delivery } : {}),
            ...(body.dismissed === true ? { dismissed: true } : {}),
        };
        return jsonResponse(settings);
    };
    const app = await loadApp({ fetch });
    const click = clicker(app);
    app.state.review = reviewFixture();
    app.state.settings = settings;
    app.run("renderBanner()");
    assert.equal(app.node("#banner").hidden, false);

    await click("learning-set", { enabled: "false" });
    assert.deepEqual(posts.at(-1), ["POST", "/api/settings", { autoSaveLearnedRules: false }]);
    assert.equal(app.state.settings.autoSaveLearnedRules, false);
    assert.equal(app.node("#banner").hidden, true, "choosing manual saving settles the question");
    assert.equal(app.node("#toast").textContent, "Auto-save learned rules: Off");

    settings = settingsFixture();
    app.state.settings = settings;
    await click("learning-dismiss");
    assert.deepEqual(posts.at(-1), ["POST", "/api/settings", { dismissed: true }]);
    assert.equal(app.node("#banner").hidden, true);
    assert.equal(app.state.settings.configured, false, "Dismiss leaves the auto-save setting at its default");
    assert.equal(app.state.settings.autoSaveLearnedRules, false);

    await click("configure");
    assert.equal(dialog(app).autoSaveLearnedRules, false);
    assert.equal(dialog(app).delivery, "immediate");
    await app.run("onChange")({ target: Object.assign(new MockElement("INPUT"), { name: "autoSaveLearnedRules", checked: true }) });
    await app.run("onChange")({ target: { name: "delivery", value: "batch" } });
    const settingsMenu = app.node(".review-settings-menu");
    const settingsSummary = app.node(".review-settings-menu > summary");
    app.node('[data-action="configure"]').closest = (selector) => selector === "details:not([open])" ? settingsMenu : null;
    settingsMenu.querySelector = (selector) => selector === "summary" ? settingsSummary : null;
    await click("dialog-save");
    assert.deepEqual(posts.at(-1), ["POST", "/api/settings", { autoSaveLearnedRules: true, delivery: "batch" }]);
    assert.equal(app.state.dialog, null);
    assert.equal(app.state.settings.autoSaveLearnedRules, true);
    assert.equal(app.state.settings.delivery, "batch");
    assert.equal(app.node("#dialog").innerHTML, "");
    assert.equal(app.node("#toast").textContent, "Saved. Auto-save learned rules: On · Delivery: Batch");
    assert.equal(app.focused.at(-1), ".review-settings-menu > summary", "focus returns to the visible Settings summary after the menu collapses");

    await click("configure");
    failure = "disk full";
    await app.run("onChange")({ target: Object.assign(new MockElement("INPUT"), { name: "autoSaveLearnedRules", checked: false }) });
    await click("dialog-save");
    assert.equal(dialog(app).saving, false);
    assert.equal(dialog(app).error, "disk full");
    assert.equal(app.state.settings.autoSaveLearnedRules, true, "a failed save changes nothing");
    assert.match(app.node("#dialog").innerHTML, /role="alert">disk full</);
    assert.equal(app.focused.at(-1), '#dialog [data-action="dialog-save"]');
    failure = null;
    await click("dialog-save");
    assert.equal(app.state.dialog, null, "retrying after the failure succeeds");
    assert.equal(app.state.settings.autoSaveLearnedRules, false);

    failure = "offline";
    await click("learning-set", { enabled: "true" });
    assert.equal(app.state.settings.autoSaveLearnedRules, false);
    assert.equal(app.node("#toast").textContent, "offline");
    assert.equal(app.node("#toast").className, "error");
});

test("the Configure dialog closes from Cancel or a click on the backdrop, but not from a click inside it or while saving", async () => {
    const app = await loadApp();
    const click = clicker(app);
    app.state.review = reviewFixture();
    app.state.settings = settingsFixture({ configured: true });

    await click("configure");
    const backdrop = Object.assign(new MockElement("DIV"), { dataset: { action: "dialog-backdrop" } });
    backdrop.closest = () => backdrop;
    await app.run("onClick")({ target: { closest: () => backdrop } });
    assert.notEqual(app.state.dialog, null, "a click that landed inside the dialog does not close it");
    await app.run("onClick")({ target: backdrop });
    assert.equal(app.state.dialog, null);

    await click("configure");
    dialog(app).saving = true;
    await click("dialog-cancel");
    assert.notEqual(app.state.dialog, null);
    dialog(app).saving = false;
    await click("dialog-cancel");
    assert.equal(app.state.dialog, null);
});

test("lessons show their status next to each rule in the thread and in the Lessons learned table", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture({
        lessons: [
            { lessonId: "l-1", threadId: "t1", scope: "repo", rule: "Prefer `ILogger`", savedTo: "AGENTS.md", createdAt: "2026-01-01T00:00:00Z" },
            { lessonId: "l-2", threadId: "t1", scope: "personal", rule: "Keep <b>short</b>", status: "proposed", saveError: "Automatic save failed: offline", savedTo: null, createdAt: "2026-01-02T00:00:00Z" },
            { lessonId: "l-3", threadId: "t2", scope: "repo", rule: "Avoid globals", status: "declined", savedTo: null, createdAt: "2026-01-03T00:00:00Z" },
            { lessonId: "l-4", threadId: "t2", scope: "repo", rule: "Unknown status", status: "bogus", savedTo: null, createdAt: "2026-01-04T00:00:00Z" },
        ],
    });
    const message = (lessonIds: string[]) => renderMessage(app, { messageId: "m", author: "agent", body: "Done", outcome: "fixed", createdAt: "2026-01-02T00:00:00Z", lessonIds });

    const html = message(["l-1", "l-2", "missing"]);
    assert.match(html, /lesson-saved"[^>]*>saved<\/span> <strong>Generalization:<\/strong> Prefer <code>ILogger<\/code> <span class="muted">Saved to <code>AGENTS\.md<\/code><\/span><\/li>/, "a lesson recorded before statuses existed was saved");
    assert.match(html, /<li><span class="badge">personal<\/span> <span class="badge lesson-proposed"[^>]*>proposed<\/span> Keep &lt;b&gt;short&lt;\/b&gt;/, "a proposed lesson is not saved anywhere yet");
    assert.match(html, /data-action="save-lesson" data-lesson="l-2" data-proposal="[^"]*">Save guideline<\/button> <span role="status">Automatic save failed: offline<\/span>/, "an auto-save failure leaves the proposal and its manual save action visible");

    const table = app.run("lessonsView()");
    assert.match(table, /<h2>Lessons learned \(4\)<\/h2>/);
    assert.match(table, /<th>Scope<\/th><th>Status<\/th><th>Rule<\/th><th>Saved to<\/th>/);
    assert.deepEqual([...table.matchAll(/badge lesson-(\w+)"/g)].map((m) => m[1]), ["saved", "declined", "proposed", "saved"], "newest first, and an unknown status reads as saved");
    assert.match(table, /<td class="mono muted">AGENTS\.md<\/td>/);
    assert.match(table, /Keep &lt;b&gt;short&lt;\/b&gt;/);
});

test("Save guideline posts the exact rendered lesson and leaves the proposal visible after failure", async () => {
    const calls: CapturedPost[] = [];
    const app = await loadApp({ fetch: async (url, init) => {
        calls.push([init?.method ?? "GET", url, requestBody(init)]);
        return jsonResponse({ error: { message: "automatic save unavailable" } }, 500);
    } });
    const rule = "Prefer <safe> & focused";
    app.state.review = reviewFixture({
        lessons: [{ lessonId: "lesson/one", threadId: "t1", scope: "personal", rule, status: "proposed", createdAt: "2026-01-01T00:00:00Z" }],
    });
    const message = () => renderMessage(app, { messageId: "m", author: "agent", body: "Done", createdAt: "2026-01-02T00:00:00Z", lessonIds: ["lesson/one"] });
    const html = message();
    assert.match(html, /Prefer &lt;safe&gt; &amp; focused/);
    const encodedProposal = required(html.match(/data-proposal="([^"]*)"/))[1];
    const renderedProposal = JSON.parse(encodedProposal
        .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&")) as { rule: string; scope: string };
    assert.deepEqual(renderedProposal, { rule, scope: "personal" });

    await clicker(app)("save-lesson", { lesson: "lesson/one", proposal: JSON.stringify(renderedProposal) });
    assert.deepEqual(calls, [["POST", "/api/lessons/lesson%2Fone/save", { rule, scope: "personal" }]]);
    assert.equal(app.node("#toast").textContent, "automatic save unavailable");
    assert.match(message(), /<span class="badge lesson-proposed"[^>]*>proposed<\/span> Prefer &lt;safe&gt; &amp; focused <button data-action="save-lesson"[^>]*>Save guideline<\/button>/);
});

test("the empty Lessons learned view explains the current auto-save setting", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const empty = (settings: RuntimeState["settings"]) => {
        app.state.settings = settings;
        return app.run("lessonsView()");
    };
    assert.match(empty(null), /Copilot proposes reusable guidelines when your feedback reveals a settled preference\. Use Save guideline in the thread to save one\./);
    assert.match(empty(settingsFixture()), /Copilot proposes reusable guidelines when your feedback reveals a settled preference\. Use Save guideline in the thread to save one\./);
    assert.match(empty(settingsFixture({ autoSaveLearnedRules: true })), /Copilot saves reusable guidelines here/);
});

test("an empty diff explains itself per scope, and only the pending scope offers the way back", async () => {
    const app = await loadApp();
    const empty = () => app.run("emptyDiffHtml()");
    app.state.review = reviewFixture({ scope: "pending", base: "origin/<main>" });
    assert.equal(empty(), "", "nothing is claimed before the snapshot loads");
    app.state.snapshot = { files: [{ path: "a.cs", hunks: [], additions: 1, deletions: 0 }] };
    assert.equal(empty(), "");

    app.state.snapshot = { files: [] };
    assert.match(empty(), /<strong>No uncommitted changes\.<\/strong>/);
    assert.match(empty(), /<button data-action="scope" data-scope="all">Switch to All changes<\/button>/);
    assert.match(app.run("overviewView()"), /^<div class="card empty-diff">/);
    app.run("renderSide()");
    assert.match(app.node("#side").innerHTML, /No uncommitted changes\./);

    for (const scope of ["all", undefined]) {
        app.state.review = reviewFixture({ scope, base: "origin/<main>" });
        const html = empty();
        assert.match(html, /<strong>No changes to review\.<\/strong> Nothing differs from origin\/&lt;main&gt;\./);
        assert.doesNotMatch(html, /<button/);
        app.run("renderSide()");
        assert.match(app.node("#side").innerHTML, /No changes against the base\./);
    }
});

test("switching scope loads the other review, remembers each review's own view, and never sticks in the switching state", async () => {
    const calls: string[] = [];
    const reviews: Record<string, ReturnType<typeof reviewFixture>> = {
        a: reviewFixture({ reviewId: "a", currentRevisionId: "ra" }),
        b: reviewFixture({ reviewId: "b", currentRevisionId: "rb", scope: "pending" }),
    };
    let current = "a";
    let failure: string | null = null;
    let settings: ReturnType<typeof settingsFixture> | undefined = settingsFixture({ configured: true });
    const fetch = async (url: string, init?: { method?: string; body?: string }) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (url === "/api/state") return jsonResponse({ review: reviews[current], session: { busy: false }, settings });
        if (url.startsWith("/api/snapshot/")) return jsonResponse({ revisionId: url.split("/").pop(), files: [] });
        if (url === "/api/scope") {
            if (failure) return jsonResponse({ error: { message: failure } }, 500);
            current = requestBody(init).scope === "pending" ? "b" : "a";
            return jsonResponse({ reviewId: current });
        }
        throw new Error(`unexpected request ${init?.method ?? "GET"} ${url}`);
    };
    const app = await loadApp({ fetch });
    const click = clicker(app);
    app.run("render = () => {}; var switchingSeen = []; var switchingSideHtml = []; renderTop = () => { switchingSeen.push(state.switching); }; renderSide = () => { switchingSideHtml.push(comparisonHtml(state.review)); };");

    await app.run("loadState()");
    assert.equal(app.state.review.reviewId, "a");
    assert.equal(required(app.state.snapshot).revisionId, "ra");

    app.run('navigate({ type: "file", path: "src/a.cs" })');
    app.run('state.open.add("line:src/a.cs:new:5-5"); state.expanded.add("t1"); state.fileFold.set("src/a.cs", true); state.content.set("ra:src/a.cs", {}); state.pendingJump = "t1"; collapsedDirs();');
    app.sessionStorage.items.set("sr:b:view", JSON.stringify({ type: "lessons" }));

    await click("scope", { scope: "pending" });
    assert.deepEqual(calls.slice(-3), ["POST /api/scope", "GET /api/state", "GET /api/snapshot/rb"]);
    assert.equal(app.state.review.reviewId, "b");
    assert.equal(required(app.state.snapshot).revisionId, "rb");
    assert.deepEqual(app.read("state.view"), { type: "lessons" }, "the other review restores its own view instead of inheriting this one");
    assert.deepEqual(app.read("[state.open.size, state.pending.size, state.expanded.size, state.fileFold.size, state.content.size]"), [0, 0, 0, 0, 0]);
    assert.equal(app.read("state.collapsedDirs"), null);
    assert.equal(app.read("state.pendingJump"), null);
    assert.equal(app.state.switching, false);
    const switchingSideHtml = app.read<string[]>("switchingSideHtml");
    assert.match(switchingSideHtml[0], /data-scope="all"[^>]* disabled/);
    assert.match(switchingSideHtml[0], /data-scope="pending"[^>]* disabled/);
    assert.doesNotMatch(switchingSideHtml[1], / disabled/, "the scope controls re-enable after the switch");

    const before = calls.length;
    await click("scope", { scope: "pending" });
    assert.equal(calls.length, before, "choosing the active scope does nothing");

    await app.run("loadState()");
    assert.deepEqual(calls.slice(before), ["GET /api/state"], "a refresh of the same review does not reload the snapshot");
    assert.deepEqual(app.read("state.view"), { type: "lessons" }, "and keeps the view");

    await click("scope", { scope: "all" });
    assert.equal(app.state.review.reviewId, "a");
    assert.deepEqual(app.read("state.view"), { type: "file", path: "src/a.cs" }, "switching back returns to where this review was left");

    failure = "boom";
    await click("scope", { scope: "pending" });
    assert.equal(app.state.review.reviewId, "a", "a failed switch stays on the current review");
    assert.equal(app.state.switching, false);
    assert.equal(app.node("#toast").textContent, "boom");
    assert.equal(app.node("#toast").className, "error");
    assert.deepEqual(app.read("switchingSeen"), [true, false, true, false, true, false]);

    settings = undefined;
    await app.run("loadState()");
    assert.equal(app.state.settings, null, "a server without settings hides the learning controls");
});

const userMessage = (messageId: string, state: string) => ({ messageId, author: "user", body: messageId, createdAt: "2026-01-01", delivery: { state } });
const draftThreads = () => [
    { threadId: "t1", kind: "overview", status: "active", messages: [userMessage("m1", "draft"), { messageId: "a1", author: "agent", body: "ok", createdAt: "2026-01-01" }, userMessage("m2", "draft")] },
    { threadId: "t2", kind: "overview", status: "active", messages: [userMessage("m3", "queued")] },
];

test("the top bar offers Submit review while drafts wait, and shows how comments reach Copilot", async () => {
    const app = await loadApp();
    const top = () => {
        app.run("renderTop()");
        return app.node("#top").innerHTML;
    };
    const footer = () => {
        app.run("renderLoadStatus()");
        return app.node("#review-status-controls").innerHTML;
    };
    app.state.settings = settingsFixture({ configured: true });
    app.state.review = reviewFixture({ threads: draftThreads() });

    let html = top();
    assert.match(html, /<button class="primary" data-action="submit-review"[^>]*>Submit review \(2\)<\/button>/, "agent replies and delivered comments are not drafts");
    app.state.submitting = true;
    html = top();
    assert.match(html, /data-action="submit-review"[^>]* disabled>Submitting…<\/button>/);
    assert.doesNotMatch(html, /Submit review \(/);
    app.state.submitting = false;
    app.state.review = reviewFixture({ threads: [draftThreads()[1]] });
    assert.doesNotMatch(top(), /submit-review/, "nothing to submit without drafts");

    for (const [delivery, deliveryMode, pill, reask] of [
        ["immediate", undefined, "Immediate", false],
        ["batch", "immediate", "Batch", false],
        ["ask", undefined, "Ask", false],
        ["ask", "batch", "Batch", true],
        ["ask", "immediate", "Immediate", true],
        ["unexpected", undefined, "Immediate", false],
    ]) {
        app.state.settings = settingsFixture({ configured: true, delivery });
        app.state.review = reviewFixture({ deliveryMode });
        html = top();
        assert.doesNotMatch(html, /Delivery:/);
        const footerHtml = footer();
        assert.doesNotMatch(footerHtml, /Delivery:/, `${delivery}/${deliveryMode}`);
        assert.equal(/data-action="delivery-reask"[^>]*>Change delivery</.test(footerHtml), reask, `only a decided ask-mode review offers Change delivery (${delivery}/${deliveryMode})`);
        if (reask) assert.match(footerHtml, new RegExp(`This review sends comments: ${pill}\\.`));
    }
    app.state.settings = null;
    app.state.review = reviewFixture({ threads: draftThreads() });
    html = top();
    assert.equal(footer(), "");
    assert.match(html, /Submit review \(2\)/, "a comment held on request can still be submitted without settings");
});

test("an ask-mode review asks how to send comments until the reviewer chooses", async () => {
    const app = await loadApp();
    const banner = (settings: RuntimeState["settings"], review: RuntimeState["review"] | null) => {
        app.state.settings = settings;
        if (review) app.state.review = review;
        else app.run("state.review = null");
        app.run("renderBanner()");
        return app.node("#banner");
    };
    const ask = settingsFixture({ configured: true, delivery: "ask" });

    const shown = banner(ask, reviewFixture());
    assert.equal(shown.hidden, false);
    assert.match(shown.innerHTML, /How should Copilot receive your comments on this review\?/);
    assert.match(shown.innerHTML, /Until you choose, new comments wait as drafts\./);
    assert.match(shown.innerHTML, /data-action="delivery-choose" data-mode="immediate"[^>]*>Send each now</);
    assert.match(shown.innerHTML, /data-action="delivery-choose" data-mode="batch"[^>]*>Batch into a review</);
    assert.match(banner(ask, reviewFixture({ threads: [draftThreads()[1], { threadId: "t3", messages: [userMessage("m4", "draft")] }] })).innerHTML, /1 draft comment is waiting\./);
    assert.match(banner(ask, reviewFixture({ threads: draftThreads() })).innerHTML, /2 draft comments are waiting\./);

    assert.equal(banner(ask, reviewFixture({ deliveryMode: "batch" })).hidden, true, "a decided review is not asked again");
    assert.equal(banner(ask, reviewFixture({ deliveryMode: "immediate" })).hidden, true);
    assert.equal(banner(settingsFixture({ configured: true, delivery: "batch" }), reviewFixture()).hidden, true);
    assert.equal(banner(null, reviewFixture()).hidden, true);
    assert.equal(banner(ask, null).hidden, true);

    const both = banner(settingsFixture({ delivery: "ask" }), reviewFixture());
    assert.equal(required(both.innerHTML.match(/class="banner-row"/g)).length, 2, "the learning and delivery questions can show together");
});

test("the composer and the draft badge follow the delivery mode", async () => {
    const app = await loadApp();
    const composer = () => app.run(`composerHtml("file:a.cs", { kind: "file", path: "a.cs" })`);
    const setMode = (delivery: string | null, deliveryMode?: string) => {
        app.state.settings = delivery ? settingsFixture({ configured: true, delivery }) : null;
        app.state.review = reviewFixture({ deliveryMode });
    };

    const composerModes: Array<[string | null, string | undefined, boolean, boolean | null]> = [
        [null, undefined, false, null],
        ["immediate", undefined, false, null],
        ["ask", "immediate", false, null],
        ["batch", undefined, true, true],
        ["ask", undefined, true, true],
        ["ask", "batch", true, true],
    ];
    for (const [delivery, deliveryMode, batching, defaultDraft] of composerModes) {
        const label = `${delivery}/${deliveryMode}`;
        setMode(delivery, deliveryMode);
        const html = composer();
        assert.equal(app.read("defaultDraft() ?? null"), defaultDraft, `immediate lets the server decide; otherwise the composer holds (${label})`);
        if (batching) {
            assert.match(html, /<button data-action="submit" data-key="file:a.cs" data-draft="0"[^>]*>Send now<\/button>/, label);
            assert.match(html, /<button class="primary" data-action="submit" data-key="file:a.cs" data-draft="1"[^>]*>Add to review<\/button>/, label);
            assert.match(html, /Ctrl\+Enter to add to review/, label);
        } else {
            assert.match(html, /<button class="primary" data-action="submit" data-key="file:a.cs"\s*>Comment<\/button>/, label);
            assert.doesNotMatch(html, /data-draft=|Add to review/, label);
            assert.match(html, /Ctrl\+Enter to send/, label);
        }
    }

    setMode("batch");
    app.run(`state.pending.set("file:a.cs", { sending: true })`);
    assert.match(composer(), /data-draft="0" title="[^"]*" disabled>Send now<\/button><button class="primary" [^>]*data-draft="1" title="[^"]*" disabled>Saving…<\/button>/);

    const badge = renderDelivery(app, userMessage('m"1', "draft"));
    assert.match(badge, /^<span class="delivery draft" title="Held until you submit the review">Draft · /);
    assert.match(badge, /<button class="link" data-action="send-draft" data-message="m&quot;1">Send now<\/button>/);
    assert.match(badge, /<button class="link" data-action="discard-draft" data-message="m&quot;1">Discard<\/button>/);
});

test("posting a comment sends the draft flag the clicked button chose, or lets the server decide", async () => {
    const posts: CapturedPost[] = [];
    let settings = settingsFixture({ configured: true, delivery: "batch" });
    const fetch = async (url: string, init?: { method?: string; body?: string }) => {
        if (url === "/api/state") return jsonResponse({ review: reviewFixture(), session: { busy: false }, settings });
        if (url.startsWith("/api/snapshot/")) return jsonResponse({ revisionId: "r1", files: [] });
        posts.push([url, requestBody(init)]);
        return jsonResponse({ threadId: "t9", messageId: "m9", duplicate: false, draft: true });
    };
    const app = await loadApp({ fetch, CSS: { escape: (s: string) => s } });
    const click = clicker(app);
    app.run("render = () => {};");
    const box = (key: string, dataset: Record<string, string>) => {
        Object.assign(app.node(`.composer[data-key="${key}"]`), { dataset, querySelector: () => ({ value: " Rename this ", focus() {} }) });
    };
    box("file:a.cs", { kind: "file", path: "a.cs" });
    box("reply:t1", {});
    Object.assign(app.node('[data-thread-id="t9"]'), { classList: { add() {}, remove() {} } });
    await app.run("loadState()");

    const sent = async (dataset: Record<string, string>) => {
        await click("submit", dataset);
        const [url] = required(posts.at(-1));
        const body = capturedBody(posts);
        return [url, body.body, Object.hasOwn(body, "draft") ? body.draft : "server decides"];
    };
    assert.deepEqual(await sent({ key: "file:a.cs", draft: "1" }), ["/api/threads", "Rename this", true]);
    assert.deepEqual(await sent({ key: "file:a.cs", draft: "0" }), ["/api/threads", "Rename this", false]);
    assert.deepEqual(await sent({ key: "reply:t1", draft: "1" }), ["/api/threads/t1/messages", "Rename this", true]);
    assert.deepEqual(await sent({ key: "file:a.cs" }), ["/api/threads", "Rename this", true], "Ctrl+Enter in batch mode adds to the review");

    settings = settingsFixture({ configured: true, delivery: "immediate" });
    await app.run("loadState()");
    assert.deepEqual(await sent({ key: "reply:t1" }), ["/api/threads/t1/messages", "Rename this", "server decides"]);
    assert.equal(app.read("state.pending.size"), 0, "every post completed");
});

test("Send now, Discard, Submit review and the delivery question call the server and report the outcome", async () => {
    const calls: string[] = [];
    const replies = new Map();
    const fetch = async (url: string, init?: { method?: string; body?: string }) => {
        if (url === "/api/state") {
            calls.push("GET /api/state");
            return jsonResponse({ review: reviewFixture({ threads: draftThreads() }), session: { busy: false }, settings: settingsFixture({ configured: true, delivery: "ask" }) });
        }
        if (url.startsWith("/api/snapshot/")) return jsonResponse({ revisionId: "r1", files: [] });
        calls.push(`${init?.method ?? "GET"} ${url} ${init?.body ?? ""}`);
        const reply = replies.get(url);
        if (!reply) throw new Error(`unexpected request ${init?.method ?? "GET"} ${url}`);
        return typeof reply === "function" ? reply() : reply;
    };
    const app = await loadApp({ fetch });
    const click = clicker(app);
    app.run("render = () => {}; var submittingSeen = []; renderTop = () => { submittingSeen.push(state.submitting); };");
    const toast = () => [app.node("#toast").textContent, app.node("#toast").className === "error"];
    const act = async (action: string, dataset: Record<string, string> = {}) => {
        const before = calls.length;
        await click(action, dataset);
        return calls.slice(before);
    };

    replies.set("/api/messages/m%3A1/send", jsonResponse({ delivered: true, sessionMessageId: "sm-1" }));
    assert.deepEqual(await act("send-draft", { message: "m:1" }), ["POST /api/messages/m%3A1/send {}", "GET /api/state"]);
    assert.deepEqual(toast(), ["Sent to Copilot", false]);
    replies.set("/api/messages/m%3A1/send", jsonResponse({ delivered: false, error: "session closed" }));
    await act("send-draft", { message: "m:1" });
    assert.deepEqual(toast(), ["session closed", true]);

    replies.set("/api/messages/m1/discard", jsonResponse({ threadId: "t1", threadRemoved: false }));
    assert.deepEqual(await act("discard-draft", { message: "m1" }), ["POST /api/messages/m1/discard {}", "GET /api/state"]);
    assert.deepEqual(toast(), ["Draft discarded", false]);

    for (const [submitted, text] of [[3, "Sent 3 comments to Copilot"], [1, "Sent 1 comment to Copilot"]]) {
        replies.set("/api/submit", jsonResponse({ submitted, delivered: true, sessionMessageId: "sm-2" }));
        assert.deepEqual(await act("submit-review"), ["POST /api/submit {}", "GET /api/state"]);
        assert.deepEqual(toast(), [text, false]);
    }
    assert.deepEqual(app.read("submittingSeen"), [true, true], "the button shows Submitting while the request is in flight");
    assert.equal(app.state.submitting, false);
    replies.set("/api/submit", jsonResponse({ submitted: 2, delivered: false, error: "session closed" }));
    await act("submit-review");
    assert.deepEqual(toast(), ["session closed", true]);
    replies.set("/api/submit", jsonResponse({ error: { message: "disk full" } }, 500));
    assert.deepEqual(await act("submit-review"), ["POST /api/submit {}", "GET /api/state"], "the review is reloaded even when the submission fails");
    assert.deepEqual(toast(), ["disk full", true]);
    assert.equal(app.state.submitting, false, "a failed submission never sticks in the submitting state");
    app.state.submitting = true;
    assert.deepEqual(await act("submit-review"), [], "a second click while submitting does nothing");
    app.state.submitting = false;

    const deliveryOutcomes: Array<[string, number, string]> = [
        ["immediate", 2, "Sending each comment now. Sent 2 waiting drafts."],
        ["immediate", 1, "Sending each comment now. Sent 1 waiting draft."],
        ["immediate", 0, "Sending each comment now"],
        ["batch", 0, "Batching comments. Submit the review when you are done."],
    ];
    for (const [mode, submitted, text] of deliveryOutcomes) {
        replies.set("/api/delivery", jsonResponse({ mode, submitted }));
        assert.deepEqual(await act("delivery-choose", { mode }), [`POST /api/delivery {"mode":"${mode}"}`, "GET /api/state"]);
        assert.deepEqual(toast(), [text, false], `${mode} ${submitted}`);
    }
    replies.set("/api/delivery", jsonResponse({ mode: "immediate", submitted: 2, error: "session closed" }));
    await act("delivery-choose", { mode: "immediate" });
    assert.deepEqual(toast(), ["Sending each comment now, but 2 waiting drafts could not be sent: session closed", true]);
    replies.set("/api/delivery", jsonResponse({ mode: null, submitted: 0 }));
    assert.deepEqual(await act("delivery-reask"), ['POST /api/delivery {"mode":null}', "GET /api/state"]);
});

test("binary and empty file stats identify the change in the tree, file, folder and history", async () => {
    const app = await loadApp();
    const files = parseUnifiedDiff([
        "diff --git a/new.png b/new.png", "new file mode 100644", "Binary files /dev/null and b/new.png differ",
        "diff --git a/changed.bin b/changed.bin", "Binary files a/changed.bin and b/changed.bin differ",
        "diff --git a/gone.bin b/gone.bin", "deleted file mode 100644", "Binary files a/gone.bin and /dev/null differ",
        "diff --git a/new.txt b/new.txt", "new file mode 100644",
        "diff --git a/gone.txt b/gone.txt", "deleted file mode 100644",
    ].join("\n"));
    app.state.review = reviewFixture({ revisions: [{ revisionId: "r1", files: files.length, additions: 0, deletions: 0, createdAt: "" }] });
    for (const [index, [letter, label]] of [["A", "binary"], ["M", "binary"], ["D", "binary"], ["A", "empty file"], ["D", "empty file"]].entries()) {
        const file = required(files[index]);
        app.state.snapshot = { revisionId: "r1", files: [file] };
        const tree = app.run<string>('(() => { const out = []; treeHtml(buildTree(state.snapshot.files), 0, out, new Map()); return out.join(""); })()');
        const folder = app.run<string>('folderView("")');
        for (const html of [tree, folder, app.run<string>("fileView(state.snapshot.files[0])"), app.run<string>('historyFileHtml("r1", state.snapshot.files[0])')]) {
            assert.ok(html.includes(`>${letter}</span>`), file.path);
            assert.ok(html.includes(`<span class="stat">${label}</span>`), file.path);
            assert.doesNotMatch(html, /class="(?:add|del)">[+−]0</, file.path);
        }
        assert.match(folder, /0 text lines changed/);
    }
    app.state.snapshot = { revisionId: "r1", files };
    app.run("renderTop()");
    assert.match(app.node("#top").innerHTML, /5 files · 0 text lines changed/);

    const text = parseUnifiedDiff("diff --git a/text b/text\n--- a/text\n+++ b/text\n@@ -1 +1,2 @@\n-old\n+one\n+two\n");
    app.state.snapshot = { revisionId: "r1", files: [...files, ...text] };
    const folderHead = app.run<string>('folderView("").split("</div>")[0]');
    assert.match(folderHead, /class="add">\+2<\/span> <span class="del">−1<\/span>/);
});

test("the tree keeps the binary label beside symlink line counts and preserves the oversized-file note", async () => {
    const app = await loadApp();
    app.state.review = reviewFixture();
    const files = parseUnifiedDiff([
        "diff --git a/chart b/chart", "deleted file mode 120000", "--- a/chart", "+++ /dev/null", "@@ -1 +0,0 @@", "-target.png",
        "diff --git a/chart b/chart", "new file mode 100644", "Binary files /dev/null and b/chart differ",
    ].join("\n"));
    app.state.snapshot = { revisionId: "r1", files: [...files, {
        path: "large.txt", status: "added", untracked: true, additions: 0, deletions: 0,
        binary: true, hunks: [], note: "File too large to display",
    }] };
    const tree = app.run<string>('(() => { const out = []; treeHtml(buildTree(state.snapshot.files), 0, out, new Map()); return out.join(""); })()');
    assert.match(tree, /binary <span class="add">\+0<\/span> <span class="del">−1<\/span>/);
    assert.match(tree, /<span class="stat">File too large to display<\/span>/);
});

const OLD_IMAGE = "1".repeat(40);
const NEW_IMAGE = "2".repeat(40);
const IMAGE_PATH = "art/logo.png";
type ImageFile = ReturnType<typeof parseUnifiedDiff>[number];
type LoadImage = (path: string, side: "old" | "new", oid: string) => Promise<void>;

async function imageReviewApp(globals: Record<string, unknown> = {}) {
    const app = await loadApp({ CSS: { escape: (value: string) => value }, ...globals });
    const [file] = parseUnifiedDiff(`diff --git a/${IMAGE_PATH} b/${IMAGE_PATH}\nindex ${OLD_IMAGE}..${NEW_IMAGE} 100644\nBinary files a/${IMAGE_PATH} and b/${IMAGE_PATH} differ\n`);
    app.state.review = reviewFixture();
    app.state.snapshot = { revisionId: "r1", files: [file] };
    return { app, file };
}

const setImage = (app: LoadedApp, side: "old" | "new", oid: string, entry: Record<string, unknown>, path = IMAGE_PATH) =>
    app.run(`state.images.set(imageKey(${JSON.stringify(path)}, "${side}", "${oid}"), ${JSON.stringify(entry)})`);
const imageEntry = (app: LoadedApp, path: string, side: "old" | "new", oid: string) =>
    app.read(`state.images.get(imageKey(${JSON.stringify(path)}, "${side}", "${oid}"))`);
const imageHtml = (app: LoadedApp, file: ImageFile) => app.run(`imageDiffHtml(${JSON.stringify(file)})`);
const readyImage = (width: number, height: number, size: number, url = "blob:image") => ({ status: "ready", url, width, height, size });

async function reconnectingImageApp(globals: Record<string, unknown>) {
    let hello!: (event: { data: string }) => void;
    class Events {
        addEventListener(name: string, listener: typeof hello) {
            if (name === "hello") hello = listener;
        }
    }
    const { app, file } = await imageReviewApp({ EventSource: Events, ...globals });
    app.run('scheduleReload = () => {}; connect(); state.connection = "lost"');
    return { app, file, reconnect: () => hello({ data: "{}" }) };
}

test("reconnecting replaces an outstanding single-sided preview before the first request settles", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    const { app, file, reconnect } = await reconnectingImageApp({
        fetch: async () => {
            if (++requests === 1) {
                await gate;
                throw new Error("old connection");
            }
            return { ok: true, blob: async () => new Blob(["png"], { type: "image/png" }) };
        },
        Image: class { naturalWidth = 24; naturalHeight = 12; async decode() {} },
    });
    file.imageSides = { new: NEW_IMAGE };
    app.state.files = [file];
    app.run(`state.view = { type: "file", path: "${IMAGE_PATH}" }; renderRuler = () => {}; renderMain();`);
    const block = Object.assign(new MockElement(), { dataset: { imagePath: IMAGE_PATH }, outerHTML: app.node("#main").innerHTML });
    app.document.querySelectorAll = selector => selector === ".image-diff[data-image-path]"
        || (selector === ".image-diff[data-image-pending]" && block.outerHTML.includes("data-image-pending")) ? [block] : [];
    const first = app.run<LoadImage>("loadImage")(IMAGE_PATH, "new", NEW_IMAGE);
    reconnect();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 2);
    assert.match(block.outerHTML, /24 × 12 px/);
    release();
    await first;
    assert.match(block.outerHTML, /24 × 12 px/);
    app.run("pruneImages(null)");
});

test("reconnecting retries interrupted previews in the same revision but not permanent failures", async () => {
    const { app, file, reconnect } = await reconnectingImageApp({ fetch: async (url: string) => {
        if (url.includes("side=old")) throw new TypeError("Failed to fetch");
        return jsonResponse({ error: { message: "The image exceeds 2 MB." } }, 404);
    } });
    const load = app.run<LoadImage>("loadImage");
    await load(IMAGE_PATH, "old", OLD_IMAGE);
    await load(IMAGE_PATH, "new", NEW_IMAGE);
    const html = imageHtml(app, file);
    assert.match(html, /Before: .*provider/);
    assert.match(html, /After: .*exceeds 2 MB/);
    reconnect();
    assert.match(imageHtml(app, file), /data-image-pending/);
    assert.match(imageHtml(app, file), /exceeds 2 MB/);
    assert.doesNotMatch(imageHtml(app, file), /Before: .*provider/);
});

test("a background revision can retry an image preview that failed after a partial repaint", async () => {
    const { app, file } = await imageReviewApp();
    app.state.files = [file];
    app.run(`state.view = { type: "file", path: "${IMAGE_PATH}" }; renderRuler = () => {}; renderMain();`);
    const imageBlock = Object.assign(new MockElement(), { dataset: { imagePath: IMAGE_PATH }, outerHTML: "" });
    app.document.querySelectorAll = (selector) => selector === ".image-diff[data-image-path]" ? [imageBlock] : [];
    setImage(app, "old", OLD_IMAGE, { status: "failed", reason: "Image not found." });
    setImage(app, "new", NEW_IMAGE, { status: "failed", reason: "Image not found." });
    app.run("repaintImageDiffs(() => true)");
    assert.match(imageBlock.outerHTML, /Preview unavailable/);
    app.state.snapshot = { revisionId: "r2", files: [file] };
    app.run("pruneImages(state.snapshot)");
    assert.equal(app.run("renderMain(true)"), true, "the failed subtree must not be mistaken for the cached loading markup");
    assert.match(app.node("#main").innerHTML, /data-image-pending/, "the retry has a live pending-image element");
});

test("image previews show loading, size metadata and per-side fallbacks, offering comparison modes only for two different decoded images", async () => {
    const { app, file } = await imageReviewApp();
    assert.deepEqual(file.imageSides, { old: OLD_IMAGE, new: NEW_IMAGE });
    assert.deepEqual(app.read("[1023, 1024, 10 * 1024, 1.5 * 1024 * 1024].map(formatBytes)"), ["1023 B", "1.0 KB", "10 KB", "1.5 MB"]);

    let html = imageHtml(app, file);
    assert.match(html, /^<div class="image-diff" data-image-path="art\/logo.png" data-image-pending>/, "unloaded sides ask to be fetched near the viewport");
    assert.equal(html.match(/Loading preview…/g)?.length, 2);
    assert.doesNotMatch(html, /image-modes|<img/);

    setImage(app, "old", OLD_IMAGE, readyImage(640, 480, 2048));
    setImage(app, "new", NEW_IMAGE, { status: "failed", reason: "Image not found." });
    html = imageHtml(app, file);
    assert.doesNotMatch(html, /data-image-pending|image-modes/);
    assert.match(html, /<figcaption class="old">Before <span class="image-meta">640 × 480 px · 2\.0 KB<\/span><\/figcaption><div class="image-stage"><img data-image-key="old:1{40}:art\/logo.png" alt="Before: art\/logo.png"><\/div>/);
    assert.match(html, /<figcaption class="new">After<\/figcaption><div class="image-stage"><p class="muted">Preview unavailable: /);

    setImage(app, "old", OLD_IMAGE, { status: "failed", reason: "Image not found." });
    assert.match(imageHtml(app, file), /<div class="card muted">Binary file not shown\. Preview unavailable: /, "an unreadable image falls back to the binary message");

    setImage(app, "old", OLD_IMAGE, readyImage(640, 480, 2048));
    setImage(app, "new", NEW_IMAGE, readyImage(800, 600, 3 * 1024 * 1024));
    html = imageHtml(app, file);
    assert.match(html, /After <span class="image-meta">800 × 600 px · 3\.0 MB<\/span>/);
    assert.deepEqual([...html.matchAll(/data-mode="([^"]+)" aria-pressed="(true|false)">([^<]+)</g)].map((match) => match.slice(1)),
        [["2-up", "true", "2-up"], ["swipe", "false", "Swipe"], ["onion", "false", "Onion skin"]]);

    setImage(app, "old", NEW_IMAGE, readyImage(800, 600, 3 * 1024 * 1024));
    assert.doesNotMatch(imageHtml(app, { ...file, imageSides: { old: NEW_IMAGE, new: NEW_IMAGE } }), /image-modes/, "identical bytes have nothing to compare");
    html = imageHtml(app, { ...file, status: "added", oldPath: null, imageSides: { new: NEW_IMAGE } });
    assert.equal(html.match(/<figure>/g)?.length, 1);
    assert.doesNotMatch(html, /image-modes|Before/);
    setImage(app, "new", NEW_IMAGE, readyImage(0, 0, 512));
    html = imageHtml(app, file);
    assert.match(html, /After <span class="image-meta">512 B<\/span>/, "an image without intrinsic dimensions reports only its size");
    assert.doesNotMatch(html, /image-modes/);
});

test("swipe and onion skin stack both images on a stage sized to the larger one, and their sliders update the view in place", async () => {
    const { app, file } = await imageReviewApp();
    const click = clicker(app);
    setImage(app, "old", OLD_IMAGE, readyImage(400, 200, 100));
    setImage(app, "new", NEW_IMAGE, readyImage(800, 400, 100));
    await click("image-mode", { path: IMAGE_PATH, mode: "swipe" });
    assert.deepEqual(app.read(`state.imageViews.get("${IMAGE_PATH}")`), { mode: "swipe", split: 50, opacity: 50 });
    assert.ok(app.focused.includes(`.image-diff[data-image-path="${IMAGE_PATH}"] [data-action="image-mode"][data-mode="swipe"]`), "the pressed mode keeps focus");
    let html = imageHtml(app, file);
    assert.match(html, /aria-pressed="true">Swipe</);
    assert.match(html, /<div class="image-compare swipe" style="--split:50%;--opacity:50;aspect-ratio:800 \/ 400;width:min\(100%, 800px, calc\(50vh \* 800 \/ 400\)\)">/);
    assert.match(html, /<div class="image-layer old"><img data-image-key="old:1{40}:art\/logo.png" alt="Before: art\/logo.png" style="width:50%"><\/div><div class="image-layer new"><img data-image-key="new:2{40}:art\/logo.png" alt="After: art\/logo.png" style="width:100%"><\/div>/);
    assert.match(html, /<input type="range" class="image-swipe" min="0" max="100" value="50" aria-label="[^"]+" data-image-control="split" data-path="art\/logo.png">/);
    assert.match(html, /Before<\/span> 400 × 200 px · 100 B<\/span><span><span class="image-side-label new">After<\/span> 800 × 400 px · 100 B/);
    assert.doesNotMatch(html, /image-sides|data-image-control="opacity"/);

    const properties: [string, string][] = [];
    const stage = Object.assign(new MockElement(), { style: { setProperty: (name: string, value: string) => properties.push([name, value]) } });
    const slide = (control: string, value: string) => {
        const input = Object.assign(new MockElement("INPUT"), { value, dataset: { imageControl: control, path: IMAGE_PATH } });
        input.closest = () => Object.assign(new MockElement(), { querySelector: () => stage });
        return app.run("onInput")({ target: input });
    };
    slide("split", "120");
    slide("split", "-5");
    assert.deepEqual(properties, [["--split", "100%"], ["--split", "0%"]], "dragging restyles the stage without re-rendering it");
    assert.equal(app.read(`state.imageViews.get("${IMAGE_PATH}").split`), 0);

    await click("image-mode", { path: IMAGE_PATH, mode: "onion" });
    slide("opacity", "25");
    assert.deepEqual(properties.at(-1), ["--opacity", "25"]);
    html = imageHtml(app, file);
    assert.match(html, /<div class="image-compare onion" style="--split:0%;--opacity:25;/);
    assert.match(html, /<input type="range" min="0" max="100" value="25" aria-label="After image opacity" data-image-control="opacity"/);
    assert.doesNotMatch(html, /image-swipe/);
    await click("image-mode", { path: IMAGE_PATH, mode: "unknown" });
    assert.deepEqual(app.read(`state.imageViews.get("${IMAGE_PATH}")`), { mode: "onion", split: 0, opacity: 25 });
});

test("an SVG keeps its textual diff below the preview and falls back to its source when the preview is unavailable", async () => {
    const { app } = await imageReviewApp();
    const [svg] = parseUnifiedDiff(`diff --git a/art/icon.svg b/art/icon.svg\nnew file mode 100644\nindex 0000000..${NEW_IMAGE}\n--- /dev/null\n+++ b/art/icon.svg\n@@ -0,0 +1 @@\n+<svg xmlns="http://www.w3.org/2000/svg"/>\n`);
    svg.imageSides = { new: NEW_IMAGE };
    app.state.snapshot = { revisionId: "r1", files: [svg] };
    app.state.files = [svg];
    let html = app.run(`fileView(${JSON.stringify(svg)}, { stacked: true })`);
    assert.ok(html.includes('class="image-diff"') && html.indexOf('class="image-diff"') < html.indexOf('<tr class="row '), "the preview precedes the source diff");
    setImage(app, "new", NEW_IMAGE, { status: "failed", reason: "Image not found." }, "art/icon.svg");
    html = app.run(`fileView(${JSON.stringify(svg)}, { stacked: true })`);
    assert.match(html, /<div class="card muted">Preview unavailable: /);
    assert.doesNotMatch(html, /Binary file not shown/);
    assert.match(html, /<tr class="row /);
});

test("images load as data: URLs for SVG and revocable blob: URLs otherwise, failing closed and pruning stale entries", async () => {
    const requests: string[] = [];
    const bodies: Record<string, Blob> = {
        "art/icon.svg": new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: "image/svg+xml" }),
        [IMAGE_PATH]: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
    };
    let decodeFails = false;
    class FakeImage {
        src = "";
        naturalWidth = 0;
        naturalHeight = 0;
        async decode() {
            if (decodeFails) throw new Error("EncodingError");
            [this.naturalWidth, this.naturalHeight] = [24, 12];
        }
    }
    class FakeFileReader {
        result: string | null = null;
        error: Error | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
            void blob.arrayBuffer().then((bytes) => {
                this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString("base64")}`;
                this.onload?.();
            });
        }
    }
    const fetch = async (url: string) => {
        if (url === "/api/refresh") return jsonResponse({});
        requests.push(url);
        const body = bodies[new URLSearchParams(url.split("?")[1]).get("path") ?? ""];
        return body ? { ok: true, blob: async () => body } : jsonResponse({ error: { message: "Image not found." } }, 404);
    };
    const { app } = await imageReviewApp({ fetch, Image: FakeImage, FileReader: FakeFileReader });
    const loadImage = app.run<LoadImage>("loadImage");
    const SVG_IMAGE = "3".repeat(40);
    const BROKEN_IMAGE = "4".repeat(40);

    await loadImage("art/icon.svg", "new", SVG_IMAGE);
    assert.equal(requests[0], "/api/diff-image/r1?review=r&path=art%2Ficon.svg&side=new");
    const svgUrl = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64")}`;
    assert.deepEqual(imageEntry(app, "art/icon.svg", "new", SVG_IMAGE), readyImage(24, 12, bodies["art/icon.svg"].size, svgUrl), "SVG never gets a same-origin URL");

    // Another path with the same bytes whose working-tree file changed after capture.
    await loadImage("stale.png", "new", NEW_IMAGE);
    assert.deepEqual(imageEntry(app, "stale.png", "new", NEW_IMAGE), { status: "failed", reason: "Image not found." });
    await loadImage(IMAGE_PATH, "new", NEW_IMAGE);
    const pngUrl = app.read<{ url: string }>(`state.images.get(imageKey("${IMAGE_PATH}", "new", "${NEW_IMAGE}"))`).url;
    assert.match(pngUrl, /^blob:/, "one path's failure does not hide another path with identical bytes");
    assert.ok(resolveObjectURL(pngUrl));
    await loadImage(IMAGE_PATH, "new", NEW_IMAGE);
    assert.equal(requests.length, 3, "a cached image is not fetched again");

    await loadImage("missing.png", "old", OLD_IMAGE);
    assert.deepEqual(imageEntry(app, "missing.png", "old", OLD_IMAGE), { status: "failed", reason: "Image not found." });
    decodeFails = true;
    await loadImage(IMAGE_PATH, "old", BROKEN_IMAGE);
    assert.deepEqual(imageEntry(app, IMAGE_PATH, "old", BROKEN_IMAGE), { status: "failed", reason: "The browser could not decode the image." });

    const key = (path: string, side: string, oid: string) => `${side}:${oid}:${path}`;
    app.state.snapshot = { revisionId: "r1", files: [
        { path: "art/icon.svg", imageSides: { new: SVG_IMAGE } },
        { path: IMAGE_PATH, imageSides: { old: BROKEN_IMAGE, new: NEW_IMAGE } },
        { path: "stale.png", imageSides: { new: NEW_IMAGE } },
        { path: "missing.png", imageSides: { old: OLD_IMAGE } },
    ] };
    app.run("loadState = async () => {}");
    await app.run<Promise<void>>("refreshReview()");
    assert.deepEqual(app.read("[...state.images.keys()]"), [key("art/icon.svg", "new", SVG_IMAGE), key(IMAGE_PATH, "new", NEW_IMAGE)],
        "a Refresh that keeps the revision still retries failed images");

    // The next revision references the SVG and the missing image; only decoded images it still shows survive.
    app.run(`pruneImages({ files: [{ path: "art/icon.svg", imageSides: { new: "${SVG_IMAGE}" } }, { path: "missing.png", imageSides: { old: "${OLD_IMAGE}" } }] })`);
    assert.deepEqual(app.read("[...state.images.keys()]"), [key("art/icon.svg", "new", SVG_IMAGE)]);
    assert.equal(resolveObjectURL(pngUrl), undefined, "an image no longer shown releases its blob URL");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = await imageReviewApp({ fetch: async (url: string) => { await gate; return fetch(url); }, Image: FakeImage });
    decodeFails = false;
    const loadSlowly = slow.app.run<LoadImage>("loadImage");
    const pending = [loadSlowly(IMAGE_PATH, "new", NEW_IMAGE), loadSlowly("old/logo.png", "new", OLD_IMAGE)];
    assert.deepEqual(imageEntry(slow.app, IMAGE_PATH, "new", NEW_IMAGE), { status: "loading" });
    // The next revision renamed old/logo.png to new/logo.png, whose bytes the pending request can no longer read.
    slow.app.run(`pruneImages({ files: [{ path: "new/logo.png", imageSides: { new: "${OLD_IMAGE}" } }] })`);
    release();
    await Promise.all(pending);
    assert.deepEqual(slow.app.read("[...state.images.keys()]"), [], "a load that finishes after its revision moved on is discarded, so a renamed image is fetched at its new path");
});
