import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { ANCHOR, ANCHOR_OFFSET, FILE, delay, fixture, launch, lines, openAnchor, settle, startServer, watchAnchor } from "./refresh-harness.mjs";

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

test("the file filter preserves the comparison and focused input across clearing and refresh", async (t) => {
    const browser = await launch();
    if (!browser) return t.skip("No Chromium-based browser is available.");
    const f = await fixture();
    const server = await startServer(f, "file-filter");
    t.after(async () => {
        await browser.close();
        await server.close();
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage();
    await page.goto(server.url);
    const comparison = page.locator('#side [data-menu="comparison"]');
    const filter = page.locator('#side [data-menu="filter"]');
    const query = page.getByRole("searchbox", { name: "Filter files by path" });
    await comparison.click();
    await page.locator("#file-menu .commit").click();
    const selected = await comparison.innerText();
    await filter.click();
    await query.fill("missing.ts");
    await page.keyboard.press("Escape");
    await page.locator('#side [data-action="file-clear"]').click();
    assert.equal(await comparison.innerText(), selected);
    await filter.click();
    await query.fill("long");
    for (const key of ["Enter", "Escape"]) {
        await query.dispatchEvent("keydown", { key, isComposing: true, bubbles: true });
        assert.ok(await query.isVisible(), `composing ${key} leaves Filter open`);
    }
    const input = await query.elementHandle();
    await page.keyboard.press("ArrowLeft");
    await mkdir(path.join(f.repo, "docs"));
    await f.put("docs/new.ts", "export const value = 1;\n");
    await f.service.refresh(f.reviewId);
    await page.locator('#file-menu [data-filter="folder"] option[value="docs/"]').waitFor({ state: "attached" });
    assert.ok(await input?.evaluate(el => el === document.activeElement && el instanceof HTMLInputElement && el.selectionStart === 3));
    const side = page.locator("#side");
    const top = await page.locator("#file-menu").evaluate(el => el.getBoundingClientRect().top);
    await side.evaluate(el => {
        const trigger = el.querySelector('[data-menu="filter"]')!;
        el.style.height = `${trigger.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 10}px`;
        el.scrollTop = 10;
    });
    await page.waitForFunction(y => document.querySelector("#file-menu")?.getBoundingClientRect().top === y - 10, top);
    await side.evaluate(el => {
        el.style.height = "32px";
        el.scrollTop = el.scrollHeight;
    });
    assert.ok(await filter.evaluate(el => el.getBoundingClientRect().bottom <= el.closest("#side")!.getBoundingClientRect().top));
    await query.waitFor({ state: "hidden" });
});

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
        const link = discussion.locator(`.msg[data-message-id="${thread.messages[0].messageId}"] a[data-external-link]`).nth(1);
        await link.focus();
        await f.service.addMessage(f.reviewId, thread.threadId, {
            author: "agent", body: "Another [reference](https://example.test/guide) in a different message.",
        });
        await settle(f, page, anchor);
        assert.ok(await link.evaluate((el) => el === document.activeElement),
            "keyboard focus stays on the same link in the same message");
    });
});
