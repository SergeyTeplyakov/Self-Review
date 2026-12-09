import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { Delivery, ReviewService, Store, runGit, startReviewServer } from "./modules.mjs";

const LINE_COUNT = 400;
const FILE = "src/long.ts";
const ANCHOR = "export const line250 = 250;";
const ANCHOR_OFFSET = 200;

const lines = (edit: (lines: string[]) => void = () => {}) => {
    const result = Array.from({ length: LINE_COUNT }, (_, i) => `export const line${i + 1} = ${i + 1};`);
    edit(result);
    return `${result.join("\n")}\n`;
};

async function launch(): Promise<Browser | null> {
    const channels = [...new Set([process.env.MR_BROWSER_CHANNEL, "msedge", "chrome"].filter(Boolean)), undefined];
    for (const channel of channels) {
        try {
            return await chromium.launch(channel ? { channel } : {});
        } catch {
            // Try the next installed browser.
        }
    }
    return null;
}

async function fixture() {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "refresh-viewport-"));
    const repo = path.join(tmp, "repo");
    await mkdir(path.join(repo, "src"), { recursive: true });
    const git = (...args: string[]) => runGit(repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
        "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args]);
    const put = (file: string, text: string) => writeFile(path.join(repo, ...file.split("/")), text);
    await git("init", "-q", "-b", "main");
    await put(FILE, lines());
    await git("add", ".");
    await git("commit", "-qm", "base");
    await git("checkout", "-qb", "feature");
    await put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
    }));
    await git("commit", "-qam", "feature");
    const service = new ReviewService({ store: new Store(path.join(tmp, "data")) });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main", scope: "all" });
    return { tmp, repo, put, service, reviewId };
}

async function startServer(f: Awaited<ReturnType<typeof fixture>>, instanceId: string) {
    return startReviewServer({
        instanceId, getReviewId: () => f.reviewId, service: f.service,
        delivery: new Delivery({ service: f.service, send: async () => { throw new Error("Unexpected delivery"); } }),
        webRoot: fileURLToPath(new URL("../dist/web/", import.meta.url)),
        findPullRequest: async () => null,
    });
}

type Sample = { kind: string; offset: number | null; at: number };

// Measure against the pane's initial top, so a changed header cannot hide screen-relative movement.
// The "focused-editor" target follows whichever comment editor has keyboard focus, so a replaced editor is still measured.
async function watchAnchor(page: Page, target?: { selector: string; offset: number } | "focused-editor") {
    await page.evaluate(({ anchor, target }) => {
        const main = document.querySelector<HTMLElement>("#main");
        if (!main) throw new Error("Main content pane is missing.");
        const paneTop = main.getBoundingClientRect().top;
        const samples: Array<{ kind: string; offset: number | null; at: number }> = [];
        let renders = 0;
        const focusedEditor = () => {
            const el = document.activeElement;
            return el instanceof HTMLTextAreaElement && el.dataset.composer && main.contains(el) ? el : null;
        };
        const locate = () => target === "focused-editor" ? focusedEditor()
            : target ? main.querySelector(target.selector)
            : [...main.querySelectorAll("tr.row td.code")].find((td) => td.textContent === anchor);
        // Position and observe one live DOM; a remote locator can be detached by a queued refresh before evaluation.
        if (target && target !== "focused-editor") {
            const cell = locate();
            if (!cell) throw new Error("Discussion anchor is missing.");
            main.scrollTop += cell.getBoundingClientRect().top - paneTop - target.offset;
            const actual = cell.getBoundingClientRect().top - paneTop;
            if (Math.abs(actual - target.offset) > 1) throw new Error(`Discussion anchor starts at ${actual}, expected ${target.offset}.`);
        }
        const measure = (kind: string) => {
            const cell = locate();
            const offset = cell ? cell.getBoundingClientRect().top - paneTop : null;
            samples.push({ kind, offset, at: performance.now() });
        };
        measure("initial");
        new MutationObserver(() => measure("mutation")).observe(main, { childList: true, subtree: true, characterData: true });
        new MutationObserver(() => renders++).observe(main, { childList: true });
        const frame = () => {
            measure("frame");
            requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        Object.assign(window, { anchorSamples: samples, anchorRenders: () => renders });
    }, { anchor: ANCHOR, target });
    return {
        samples: () => page.evaluate(() => (window as unknown as { anchorSamples: Sample[] }).anchorSamples.slice()),
        renders: () => page.evaluate(() => (window as unknown as { anchorRenders: () => number }).anchorRenders()),
    };
}

async function openAnchor(page: Page, url: string) {
    await page.goto(url);
    await page.locator(`#side [data-action="nav"][data-view="file"][data-path="${FILE}"]`).first().click();
    await page.locator(`.file-section[data-file="${FILE}"] .diff.full`).waitFor();
    return page.evaluate(({ anchor, offset }) => {
        const main = document.querySelector<HTMLElement>("#main");
        const cell = main && [...main.querySelectorAll("tr.row td.code")].find((td) => td.textContent === anchor);
        if (!main || !cell) throw new Error("Anchor line is not rendered.");
        main.scrollTop += cell.getBoundingClientRect().top - main.getBoundingClientRect().top - offset;
        return cell.getBoundingClientRect().top - main.getBoundingClientRect().top;
    }, { anchor: ANCHOR, offset: ANCHOR_OFFSET });
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Selects part of the anchor line across the highlighted tokens it is split into, and returns the selected text.
async function selectInAnchor(page: Page, part: string) {
    return page.evaluate(({ anchor, part }) => {
        const cell = [...document.querySelectorAll("#main tr.row td.code")].find((td) => td.textContent === anchor);
        if (!cell) throw new Error("Anchor line is not rendered.");
        const point = (offset: number): [Node, number] => {
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const length = node.textContent?.length ?? 0;
                if (offset <= length) return [node, offset];
                offset -= length;
            }
            throw new Error("The offset is outside the anchor line.");
        };
        const from = anchor.indexOf(part);
        document.getSelection()?.setBaseAndExtent(...point(from + part.length), ...point(from));
        return document.getSelection()?.toString();
    }, { anchor: ANCHOR, part });
}

async function settle(f: Awaited<ReturnType<typeof fixture>>, page: Page, anchor: Awaited<ReturnType<typeof watchAnchor>>) {
    const started = Date.now();
    const deadline = started + 60_000;
    let idle = false;
    let quiet = 0;
    let published = false;
    while (Date.now() < deadline) {
        await delay(250);
        idle = f.service.refreshState(f.reviewId).status === "idle";
        const revision = (await f.service.getReview(f.reviewId)).currentRevisionId;
        const browser = await page.evaluate((revision) => {
            const samples = (window as unknown as { anchorSamples: Sample[] }).anchorSamples;
            const last = samples.filter((s) => s.kind === "mutation").at(-1);
            return {
                quiet: performance.now() - (last?.at ?? 0),
                published: document.querySelector('#top .pill[title^="Revision captured"]')?.textContent?.startsWith(`${revision} ·`) === true
                    && document.querySelector<HTMLElement>("#review-status")?.hidden === true,
            };
        }, revision);
        quiet = Math.min(browser.quiet, Date.now() - started);
        published = browser.published;
        if (idle && published && quiet > 2000) return;
    }
    throw new Error(`The review did not settle: refresh ${idle ? "idle" : "running"}, published ${published}, ${Math.round(quiet)} ms since the last change, ${await anchor.renders()} renders.`);
}

test("a burst of checkout updates keeps the line being read in place without redundant redraws", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const servers: Array<{ close(): Promise<void> }> = [];
    let phase = "opening the file";
    // Hooks run in order and stop at the first failure, so one hook closes everything before removing the fixture;
    // a server left open would keep the test process alive.
    t.after(async () => {
        if (phase !== "done") t.diagnostic(`Stopped while ${phase}.`);
        await browser.close().catch(() => undefined);
        for (const server of servers) await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const server = await startServer(f, "viewport");
    servers.push(server);
    // A second panel on the same review receives the same updates and store echoes.
    const other = await startServer(f, "viewport-other");
    servers.push(other);
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const before = await openAnchor(page, server.url);
    assert.ok(Math.abs(before - ANCHOR_OFFSET) <= 1, `anchor starts at ${before}`);
    await (await browser.newPage()).goto(other.url);
    const anchor = await watchAnchor(page);
    const selected = "const line250 = 250";
    assert.equal(await selectInAnchor(page, selected), selected);
    const sideButton = page.locator('#side button[data-action="fold-tree"][data-fold="1"]');
    await sideButton.focus();
    const originalButton = await sideButton.elementHandle();
    const reloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/state");
    f.service.changed(f.reviewId, "store");
    await (await reloaded).finished();
    await settle(f, page, anchor);
    assert.ok(await originalButton?.evaluate((button) => button.isConnected && button === document.activeElement),
        "an unchanged background update preserves the sidebar node and focus");
    const refresh = page.locator('#top button[data-action="refresh"]');
    await refresh.focus();
    const originalRefresh = await refresh.elementHandle();
    const headerReloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/state");
    f.service.changed(f.reviewId, "store");
    await (await headerReloaded).finished();
    await settle(f, page, anchor);
    assert.ok(await originalRefresh?.evaluate((button) => button.isConnected && button === document.activeElement),
        "an unchanged background update preserves the header node and focus");
    await sideButton.focus();
    let releaseContent = () => {};
    let contentRequested = () => {};
    const heldContent = new Promise<void>((resolve) => { releaseContent = resolve; });
    const requestedContent = new Promise<void>((resolve) => { contentRequested = resolve; });
    await page.route("**/api/content/r3?*", async (route) => {
        contentRequested();
        await heldContent;
        await route.continue();
    }, { times: 1 });
    // Edits below the anchor, above it (shifting it down by inserted lines), and in another file.
    const steps = [
        () => f.put(FILE, lines((l) => {
            l[19] = "export const line20 = 2000;"; l[379] = "export const line380 = 38000;"; l[299] = "export const line300 = 30000;";
        })),
        () => f.put(FILE, lines((l) => {
            l[19] = "export const line20 = 2000;"; l[379] = "export const line380 = 38000;"; l[299] = "export const line300 = 30000;";
            l.splice(100, 0, "// one", "// two", "// three", "// four", "// five");
        })),
        () => f.put("src/other.ts", "export const other = 1;\n"),
        () => f.put(FILE, lines((l) => {
            l[19] = "export const line20 = 2000;"; l[379] = "export const line380 = 38000;"; l[299] = "export const line300 = 30000;";
            l.splice(100, 0, "// one", "// two", "// three", "// four", "// five");
            l[29] = "export const line30 = 3000;";
        })),
    ];
    for (const [index, step] of steps.entries()) {
        phase = `applying update ${index + 1}`;
        if (index === 2) await settle(f, page, anchor);
        const unchanged = index === 2 ? await page.locator("#main .diff.full").elementHandle() : null;
        await step();
        await f.service.refresh(f.reviewId);
        if (index === 1) {
            await requestedContent;
            let settled = false;
            const settling = settle(f, page, anchor).then(() => { settled = true; });
            try {
                await delay(2500);
                assert.equal(settled, false, "pending revision content must not count as a settled canvas");
            } finally {
                releaseContent();
            }
            await settling;
        }
        await delay(300);
        if (unchanged) {
            await settle(f, page, anchor);
            assert.ok(await unchanged.evaluate((table) => table.isConnected),
                "an unrelated-file update does not replace the open file");
            assert.ok(await sideButton.evaluate((button) => button === document.activeElement),
                "a changed sidebar restores focus to the same control");
        }
    }
    phase = "waiting for the canvas to settle";
    await settle(f, page, anchor);
    phase = "checking the result";
    assert.equal((await f.service.getReview(f.reviewId)).currentRevisionId, "r5", "every step must produce a revision");
    assert.ok(await page.locator(`#side [data-path="src/other.ts"]`).count() > 0, "the update appears without a manual refresh");
    const samples = await anchor.samples();
    const moved = samples.filter((s) => s.offset === null || Math.abs(s.offset - ANCHOR_OFFSET) > 1);
    assert.deepEqual(moved.slice(0, 10), [], `the anchor left its place in ${moved.length} of ${samples.length} samples`);
    const renders = await anchor.renders();
    assert.ok(renders <= steps.length, `the file view was rebuilt ${renders} times for ${steps.length} updates`);
    assert.ok(renders > 0, "the updated file view is redrawn");
    assert.equal(await page.evaluate(() => document.getSelection()?.toString()), selected, "the selected text stays selected");
    assert.ok(await page.evaluate(() => {
        const selection = document.getSelection();
        const range = selection?.getRangeAt(0);
        return range && selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    }), "a backward selection keeps its active end");
    assert.equal(await page.locator("#main tr.row.add td.code").filter({ hasText: "export const line30 = 3000;" }).count(), 1,
        "the final in-file edit appears automatically");
    phase = "checking a discussion and its unposted reply";
    await page.setViewportSize({ width: 900, height: 700 });
    const { thread } = await f.service.createThread(f.reviewId, {
        kind: "line", path: FILE, side: "new", startLine: 255, endLine: 255,
        author: "agent", body: "A discussion to keep in view.\n\nRead this explanation while the checkout changes.\n\nThe reply below is not posted.",
    });
    const discussion = page.locator(`#main [data-thread-id="${thread.threadId}"]`);
    const reply = discussion.locator("textarea");
    await reply.fill("Keep this unposted reply");
    // Resolve the live textarea and select in one browser turn; a remote element handle can be replaced between calls.
    assert.deepEqual(await page.evaluate((threadId) => {
        const textarea = document.querySelector(`#main [data-thread-id="${threadId}"] textarea`);
        if (!(textarea instanceof HTMLTextAreaElement)) throw new Error("The live reply is missing.");
        textarea.setSelectionRange(5, 9, "backward");
        return { focused: textarea === document.activeElement, start: textarea.selectionStart,
            end: textarea.selectionEnd, direction: textarea.selectionDirection };
    }, thread.threadId), { focused: true, start: 5, end: 9, direction: "backward" });
    const discussionAnchor = await watchAnchor(page, { selector: `.msg[data-message-id="${thread.messages[0].messageId}"]`, offset: -20 });
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;"; l[29] = "export const line30 = 3000;";
        l[299] = "export const line300 = 30000;"; l[379] = "export const line380 = 38000;";
        l.splice(100, 0, ...Array.from({ length: 10 }, (_, i) => `// inserted ${i}`));
    }));
    await f.service.refresh(f.reviewId);
    await settle(f, page, discussionAnchor);
    const discussionSamples = await discussionAnchor.samples();
    assert.ok(discussionSamples.length > 0);
    assert.deepEqual(discussionSamples.filter((s) => s.offset === null || Math.abs(s.offset + 20) > 1).slice(0, 10), [],
        "the visible discussion message stays at its viewport offset");
    assert.deepEqual(await reply.evaluate((textarea: HTMLTextAreaElement) => ({
        focused: textarea === document.activeElement, value: textarea.value,
        start: textarea.selectionStart, end: textarea.selectionEnd, direction: textarea.selectionDirection,
    })), { focused: true, value: "Keep this unposted reply", start: 5, end: 9, direction: "backward" });
    const originalReply = await reply.elementHandle();
    await f.put("src/other.ts", "export const other = 2;\n");
    await f.service.refresh(f.reviewId);
    await settle(f, page, discussionAnchor);
    assert.ok(await originalReply?.evaluate((textarea) => textarea.isConnected && textarea === document.activeElement),
        "revision-only reply metadata does not replace the discussion DOM");
    await discussion.locator('[data-action="toggle"]').focus();
    const author = await discussion.locator(".who").first().evaluate((el) => {
        document.getSelection()?.selectAllChildren(el);
        return el.textContent;
    });
    await f.service.addMessage(f.reviewId, thread.threadId, { author: "agent", body: "New discussion content." });
    await settle(f, page, discussionAnchor);
    assert.equal(await page.evaluate(() => document.getSelection()?.toString()), author,
        "stable discussion header text stays selected");
    phase = "checking an outdated finding and its open evidence";
    await f.service.store.updateReview(f.reviewId, (review) => {
        assert.ok(review);
        const finding = review.threads.find((t) => t.threadId === thread.threadId);
        assert.ok(finding);
        assert.ok(review.currentRevisionId);
        finding.agentReview = {
            runId: "fixture-run", revisionId: review.currentRevisionId, model: "fixture",
            category: "bug", severity: "required", assessment: "confirmed",
            evidence: { source: "requirement", baseline: "compared", validation: "tested" },
        };
        return { review };
    });
    f.service.changed(f.reviewId, "store");
    const evidence = discussion.locator("details.finding-evidence");
    await evidence.locator("summary").click();
    const status = discussion.locator("select[data-action='status']");
    await status.focus();
    await settle(f, page, discussionAnchor);
    const messageAnchor = await watchAnchor(page, { selector: `.msg[data-message-id="${thread.messages[0].messageId}"]`, offset: -20 });
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;"; l[29] = "export const line30 = 3000;";
        l[249] = "export const line250 = 25000;"; l[299] = "export const line300 = 30000;";
        l[379] = "export const line380 = 38000;";
        l.splice(100, 0, ...Array.from({ length: 10 }, (_, i) => `// inserted ${i}`));
    }));
    await f.service.refresh(f.reviewId);
    await settle(f, page, messageAnchor);
    assert.equal(await discussion.locator(".original").count(), 1, "the finding now shows its original code");
    assert.deepEqual((await messageAnchor.samples()).filter((s) => s.offset === null || Math.abs(s.offset + 20) > 1).slice(0, 10), [],
        "inserting an original-code snippet does not move the message being read");
    assert.ok(await evidence.evaluate((details: HTMLDetailsElement) => details.open), "evidence stays expanded after a necessary redraw");
    assert.ok(await status.evaluate((select) => select === document.activeElement), "thread-control focus survives changed discussion markup");
    const originalCode = await discussion.locator(".original pre").evaluate((el) => {
        document.getSelection()?.selectAllChildren(el);
        return el.textContent;
    });
    await f.service.addMessage(f.reviewId, thread.threadId, { author: "agent", body: "An update to the outdated finding." });
    await settle(f, page, messageAnchor);
    assert.equal(await page.evaluate(() => document.getSelection()?.toString()), originalCode,
        "selection in the original-code snippet survives a discussion update");
    const selectedEvidence = await evidence.locator("dd").first().evaluate((el) => {
        document.getSelection()?.selectAllChildren(el);
        return el.textContent;
    });
    await f.service.addMessage(f.reviewId, thread.threadId, { author: "agent", body: "Another discussion update." });
    await settle(f, page, messageAnchor);
    assert.equal(await page.evaluate(() => document.getSelection()?.toString()), selectedEvidence,
        "selection in the evidence fold survives a discussion update");
    await page.locator('#side [data-action="nav"][data-view="folder"][data-path="src"]').click();
    const expand = page.locator('#main button[data-action="fold-all"][data-fold="0"]');
    await expand.focus();
    await f.put("src/other.ts", "export const other = 3;\n");
    await f.service.refresh(f.reviewId);
    await settle(f, page, discussionAnchor);
    assert.ok(await expand.evaluate((button) => button === document.activeElement),
        "main-pane action focus survives changed folder markup");
    phase = "done";
});

test("background layout changes preserve visible evidence, screen position and empty selection endpoints", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const server = await startServer(f, "viewport-layout");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await openAnchor(page, server.url);
    const anchor = await watchAnchor(page);
    await settle(f, page, anchor);
    await t.test("a header-only change keeps code at the same screen coordinate without replacing it", async () => {
        const table = await page.locator("#main .diff.full").elementHandle();
        const title = (await f.service.getReview(f.reviewId)).title;
        const longer = "A longer review title that wraps while the current file stays unchanged. ".repeat(4);
        try {
            await f.service.store.updateReview(f.reviewId, (review) => {
                assert.ok(review);
                review.title = longer;
                return { review };
            });
            f.service.changed(f.reviewId, "store");
            await page.waitForFunction((title) => document.querySelector("#top .title")?.textContent === title, longer);
            await settle(f, page, anchor);
            assert.ok(await table?.evaluate((el) => el.isConnected), "a header-only update keeps the existing code DOM");
            assert.deepEqual((await anchor.samples()).filter((s) => s.offset === null || Math.abs(s.offset - ANCHOR_OFFSET) > 1).slice(0, 10), [],
                "the code stays at its absolute screen coordinate when the header wraps");
        } finally {
            await f.service.store.updateReview(f.reviewId, (review) => {
                assert.ok(review);
                review.title = title;
                return { review };
            });
            f.service.changed(f.reviewId, "store");
            await page.waitForFunction((title) => document.querySelector("#top .title")?.textContent === title, title);
            await settle(f, page, anchor);
        }
    });
    await t.test("a selection can end in an empty code cell after a redraw", async () => {
        const source = (value: number) => lines((l) => {
            l[19] = "export const line20 = 2000;";
            l[259] = "";
            l[379] = `export const line380 = ${value};`;
        });
        await f.put(FILE, source(38000));
        await f.service.refresh(f.reviewId);
        await settle(f, page, anchor);
        const selected = await page.evaluate(() => {
            const rows = [...document.querySelectorAll<HTMLTableRowElement>("#main tr.row")];
            const start = rows.find((row) => row.cells[1].textContent === "251")?.cells[3];
            const end = rows.find((row) => row.cells[1].textContent === "260")?.cells[3];
            if (!start || !end || end.childNodes.length) throw new Error("The blank-line selection fixture is missing.");
            document.getSelection()?.setBaseAndExtent(start, 0, end, 0);
            return document.getSelection()?.toString();
        });
        assert.ok(selected);
        await f.put(FILE, source(38001));
        await f.service.refresh(f.reviewId);
        await settle(f, page, anchor);
        assert.equal(await page.evaluate(() => document.getSelection()?.toString()), selected,
            "a selection ending at an empty code cell survives the update");
    });
    await t.test("expanded evidence stays in place when an original-code snippet is inserted above it", async () => {
        const { thread } = await f.service.createThread(f.reviewId, {
            kind: "line", path: FILE, side: "new", startLine: 250, endLine: 250, author: "agent",
            body: "A finding with evidence below its message.",
        });
        await f.service.store.updateReview(f.reviewId, (review) => {
            assert.ok(review?.currentRevisionId);
            const finding = review.threads.find((item) => item.threadId === thread.threadId);
            assert.ok(finding);
            finding.agentReview = {
                runId: "evidence-fixture", revisionId: review.currentRevisionId, model: "fixture",
                category: "bug", severity: "required", assessment: "confirmed",
                evidence: {
                    source: "requirement", baseline: "compared",
                    validation: Array.from({ length: 20 }, (_, i) => `Check ${i + 1}: the visible code and discussion remain stable.`).join("\n\n"),
                },
            };
            return { review };
        });
        f.service.changed(f.reviewId, "store");
        const discussion = page.locator(`#main [data-thread-id="${thread.threadId}"]`);
        await discussion.locator("details.finding-evidence summary").click();
        await settle(f, page, anchor);
        const evidence = await watchAnchor(page, {
            selector: `.finding-evidence[data-history-key="evidence:${thread.messages[0].messageId}"]`, offset: -20,
        });
        assert.ok(await discussion.locator(".msg").evaluate((el) =>
            el.getBoundingClientRect().bottom <= document.querySelector("#main")!.getBoundingClientRect().top),
        "the message is above the viewport; the reader is inside its evidence");
        await f.put(FILE, lines((l) => {
            l[19] = "export const line20 = 2000;"; l[249] = "export const line250 = 25000;";
            l[259] = ""; l[379] = "export const line380 = 38001;";
        }));
        await f.service.refresh(f.reviewId);
        await settle(f, page, evidence);
        assert.equal(await discussion.locator(".original").count(), 1);
        assert.deepEqual((await evidence.samples()).filter((s) => s.offset === null || Math.abs(s.offset + 20) > 1).slice(0, 10), [],
            "visible evidence stays at the same screen coordinate across the update");
    });
    await t.test("a focused Markdown link keeps its message and occurrence after a discussion update", async () => {
        const { thread } = await f.service.createThread(f.reviewId, {
            kind: "file", path: FILE, author: "agent",
            body: "Read the [reference](https://example.test/guide), then the same [reference](https://example.test/guide).",
        });
        const discussion = page.locator(`#main [data-thread-id="${thread.threadId}"]`);
        const link = discussion.locator(`.msg[data-message-id="${thread.messages[0].messageId}"] a[data-markdown-link]`).nth(1);
        await link.focus();
        await f.service.addMessage(f.reviewId, thread.threadId, {
            author: "agent", body: "Another [reference](https://example.test/guide) in a different message.",
        });
        await settle(f, page, anchor);
        assert.ok(await link.evaluate((el) => el === document.activeElement),
            "keyboard focus stays on the same link in the same message");
    });
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
type EditorCase = {
    // A further edit to each refreshed source, made after the added lines.
    edit?: (lines: string[]) => void;
    // Checks after each refresh that the editor sits beside the code it was written about, given the refreshed source.
    placed?: (page: Page, source: string) => Promise<void>;
};

// Focuses a comment editor and scrolls it to the given offset from the top of the main pane.
async function focusAt(page: Page, selector: string, offset: number) {
    const editor = page.locator(`#main ${selector}`);
    await editor.waitFor();
    await editor.focus();
    await editor.evaluate((el, offset) => {
        const main = document.querySelector<HTMLElement>("#main");
        if (!main) throw new Error("Main content pane is missing.");
        main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - offset;
    }, offset);
}

// Gives a comment editor keyboard focus with a draft and a backward selection, then adds lines far above it and next
// above it. Each refresh must show the new lines while the editor keeps its screen coordinate, draft, focus and selection.
async function editorKeepsItsPlace(t: TestContext, instanceId: string,
    focusEditor: (page: Page, f: Fixture, url: string) => Promise<Record<string, string>>, { edit, placed }: EditorCase = {}) {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const server = await startServer(f, instanceId);
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const target = await focusEditor(page, f, server.url);
    const draft = "Keep writing about this line";
    await page.keyboard.type(draft);
    const editor = () => page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLTextAreaElement)) return null;
        const box = el.closest<HTMLElement>(".composer");
        return {
            value: el.value, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection,
            kind: box?.dataset.kind ?? "", path: box?.dataset.path ?? "", line: box?.dataset.start ?? "",
            revision: box?.dataset.revision ?? "", thread: box?.closest<HTMLElement>("[data-thread-id]")?.dataset.threadId ?? "",
        };
    });
    await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(5, 12, "backward"));
    const expected = { value: draft, start: 5, end: 12, direction: "backward", kind: "", path: "", line: "", revision: "", thread: "", ...target };
    assert.deepEqual(await editor(), expected);
    const position = await watchAnchor(page, "focused-editor");
    const [initial] = await position.samples();
    const start = initial.offset;
    assert.ok(start !== null && start > ANCHOR_OFFSET && start < 600, `the editor starts on screen at ${start}`);
    // Lines are added far above the view, then also between the top of the view and the commented line.
    const source = (near: boolean) => lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        if (near) l.splice(245, 0, "// near 0", "// near 1", "// near 2");
        l.splice(100, 0, ...Array.from({ length: 10 }, (_, i) => `// inserted ${i}`));
        edit?.(l);
    });
    for (const near of [false, true]) {
        const text = source(near);
        await f.put(FILE, text);
        await f.service.refresh(f.reviewId);
        await settle(f, page, position);
        assert.equal(await page.locator("#main tr.row.add td.code").filter({ hasText: /^\/\/ inserted \d$/ }).count(), 10,
            "lines added far above the editor appear automatically");
        assert.equal(await page.locator("#main tr.row.add td.code").filter({ hasText: /^\/\/ near \d$/ }).count(), near ? 3 : 0,
            "lines added just above the editor appear automatically");
        const samples = await position.samples();
        assert.deepEqual(samples.filter((s) => s.offset === null || Math.abs(s.offset - start) > 1).slice(0, 10), [],
            `the focused editor left its screen coordinate ${start} in ${samples.length} samples`);
        assert.deepEqual(await editor(), expected, "the editor keeps its draft, focus, selection and original line");
        await placed?.(page, text);
    }
    await page.keyboard.type("X");
    assert.equal((await editor())?.value, `${draft.slice(0, 5)}X${draft.slice(12)}`, "typing continues at the same selection");
}

test("an active line comment editor keeps its screen coordinate, draft, focus and selection when lines are added above it", { timeout: 300_000 }, async (t) => {
    await editorKeepsItsPlace(t, "viewport-editor", async (page, f, url) => {
        await openAnchor(page, url);
        await page.locator("#main tr.row").filter({ has: page.locator("td.code", { hasText: ANCHOR }) }).locator("td.ln").nth(1).click();
        await page.locator(`#main textarea[data-composer="line:${FILE}:new:250-250"]`).waitFor();
        return { kind: "line", path: FILE, line: "250", revision: (await f.service.getReview(f.reviewId)).currentRevisionId ?? "" };
    });
});

test("an active reply editor keeps its screen coordinate, draft, focus and selection when lines are added above its discussion", { timeout: 300_000 }, async (t) => {
    await editorKeepsItsPlace(t, "viewport-reply", async (page, f, url) => {
        const { thread } = await f.service.createThread(f.reviewId, {
            kind: "line", path: FILE, side: "new", startLine: 250, endLine: 250, author: "agent", body: "A discussion to reply to.",
        });
        await openAnchor(page, url);
        await page.locator(`#main [data-thread-id="${thread.threadId}"] textarea`).click();
        return { thread: thread.threadId };
    });
});

test("an active line comment editor stays beside its added line when an identical line is added above it", { timeout: 300_000 }, async (t) => {
    const added = "export const line380 = 38000;";
    await editorKeepsItsPlace(t, "viewport-duplicate", async (page, f, url) => {
        await openAnchor(page, url);
        await page.locator("#main tr.row").filter({ has: page.locator("td.code", { hasText: added }) }).locator("td.ln").nth(1).click();
        await focusAt(page, `textarea[data-composer="line:${FILE}:new:380-380"]`, 400);
        return { kind: "line", path: FILE, line: "380", revision: (await f.service.getReview(f.reviewId)).currentRevisionId ?? "" };
    }, {
        // The copy takes the commented line's former new line number, 380.
        edit: (l) => l.splice(379, 0, added),
        placed: async (page, source) => {
            const row = await page.evaluate(() => {
                let row = document.activeElement?.closest("tr.inline")?.previousElementSibling;
                while (row && !row.matches("tr.row")) row = row.previousElementSibling;
                return row instanceof HTMLTableRowElement ? { text: row.cells[3].textContent, n: row.cells[1].textContent } : null;
            });
            assert.deepEqual(row, { text: added, n: `${source.split("\n").lastIndexOf(added) + 1}` },
                "the editor stays under the line it was written about, not under the identical line added above it");
        },
    });
});

test("an active change editor low in the view keeps its screen coordinate and change when lines are added above it", { timeout: 300_000 }, async (t) => {
    await editorKeepsItsPlace(t, "viewport-change", async (page, f, url) => {
        await openAnchor(page, url);
        const open = page.locator(`#main button[data-action="open"][data-key^="change:${FILE}:"]`).last();
        const key = await open.getAttribute("data-key") ?? "";
        await open.click();
        await focusAt(page, `textarea[data-composer="${key}"]`, 400);
        const line = await page.locator(`#main .composer[data-key="${key}"]`).getAttribute("data-start") ?? "";
        return { kind: "change", path: FILE, line, revision: (await f.service.getReview(f.reviewId)).currentRevisionId ?? "" };
    }, {
        placed: async (page) => {
            const changed = await page.evaluate(() => [...document.activeElement?.closest(".hunk-threads")?.nextElementSibling
                ?.querySelectorAll("tr.row:not(.ctx) td.code") ?? []].map((td) => td.textContent));
            assert.deepEqual(changed, ["export const line380 = 380;", "export const line380 = 38000;"],
                "the editor stays with the change it was written about");
        },
    });
});

test("an active file comment editor in a folder keeps its screen coordinate when lines are added to its file", { timeout: 300_000 }, async (t) => {
    await editorKeepsItsPlace(t, "viewport-file", async (page, f, url) => {
        // A file listed above gives room to scroll the commented file's editor low in the view.
        await f.put("src/a.ts", lines());
        await runGit(f.repo, ["add", "src/a.ts"]);
        await f.service.refresh(f.reviewId);
        await page.goto(url);
        await page.locator(`#side [data-action="nav"][data-view="folder"][data-path="src"]`).click();
        await page.locator(`#main .file-section[data-file="${FILE}"] button[data-action="open"][data-key="file:${FILE}"]`).click();
        await focusAt(page, `textarea[data-composer="file:${FILE}"]`, 400);
        return { kind: "file", path: FILE, revision: (await f.service.getReview(f.reviewId)).currentRevisionId ?? "" };
    }, {
        placed: async (page) => {
            assert.equal(await page.evaluate(() => document.activeElement?.closest<HTMLElement>(".file-section")?.dataset.file), FILE,
                "the editor stays with the file it was written about");
        },
    });
});
