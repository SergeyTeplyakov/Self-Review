import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import type { Page } from "playwright-core";
import { runGit } from "./modules.mjs";
import { ANCHOR, ANCHOR_OFFSET, FILE, type Fixture, fixture, launch, lines, openAnchor, settle, startServer, watchAnchor } from "./refresh-harness.mjs";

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

test("an empty active line editor survives a background refresh", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const server = await startServer(f, "viewport-empty-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    await page.locator("#main tr.row").filter({ has: page.locator("td.code", { hasText: ANCHOR }) }).locator("td.ln").nth(1).click();
    const field = page.locator(`#main textarea[data-composer="line:${FILE}:new:250-250"]`);
    await field.waitFor();
    await field.focus();

    const position = await watchAnchor(page, "focused-editor");
    await f.put(FILE, lines((l) => { l.splice(100, 0, ...Array.from({ length: 10 }, (_, i) => `// inserted ${i}`)); }));
    await f.service.refresh(f.reviewId);
    await settle(f, page, position);

    const activeEditor = page.locator("#main textarea:focus");
    assert.equal(await activeEditor.count(), 1, "the empty editor stays open and focused");
    assert.ok(await activeEditor.isVisible());
    const [initial] = await position.samples();
    const start = initial.offset;
    assert.ok(start !== null);
    assert.deepEqual((await position.samples()).filter((sample) => sample.offset === null
        || Math.abs(sample.offset - start) > 1).slice(0, 10), [], "the empty editor keeps its screen coordinate");
    await page.keyboard.type("Continue writing");
    assert.equal(await activeEditor.inputValue(), "Continue writing");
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

test("an active line comment editor whose line is replaced waits above the view, not beside an identical line", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    // Two identical blocks of unchanged lines, 151-157 and 301-307.
    const repeated = (l: string[]) => {
        for (const at of [150, 300]) l.splice(at, 7, ...Array.from({ length: 7 }, (_, i) => `// repeated ${i}`));
    };
    const f = await fixture(repeated);
    const server = await startServer(f, "viewport-replaced");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    const revision = (await f.service.getReview(f.reviewId)).currentRevisionId ?? "";
    // The middle line of the second block, line 304.
    await page.locator("#main tr.row").filter({ has: page.locator("td.code", { hasText: "// repeated 3" }) }).nth(1).locator("td.ln").nth(1).click();
    await page.locator(`#main textarea[data-composer="line:${FILE}:new:304-304"]`).waitFor();
    const draft = "Keep writing about this line";
    await page.keyboard.type(draft);
    await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(5, 12, "backward"));
    const editor = () => page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLTextAreaElement)) return null;
        const box = el.closest<HTMLElement>(".composer");
        const file = document.querySelector("#main .file-section");
        return {
            value: el.value, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection,
            line: box?.dataset.start ?? "", revision: box?.dataset.revision ?? "",
            beside: el.closest("tr.inline") !== null,
            above: file !== null && (el.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
            note: box?.closest(".thread")?.querySelector(":scope > .muted")?.textContent ?? "",
        };
    });
    const kept = { value: draft, start: 5, end: 12, direction: "backward", line: "304", revision };
    assert.deepEqual(await editor(), { ...kept, beside: true, above: false, note: "" });
    const position = await watchAnchor(page, "focused-editor");
    await f.put(FILE, lines((l) => {
        repeated(l);
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l[303] = "// replaced";
    }));
    await f.service.refresh(f.reviewId);
    await settle(f, page, position);
    assert.equal(await page.locator("#main tr.row.add td.code").filter({ hasText: /^\/\/ replaced$/ }).count(), 1,
        "the replacement appears automatically");
    assert.deepEqual(await editor(), {
        ...kept, beside: false, above: true, note: `Diff changed. This comment keeps its original location in ${revision}.`,
    }, "the editor keeps its draft, focus, selection and original line above the view instead of moving beside the identical line");
});

test("an active file comment editor at the top of the view keeps its screen coordinate, draft, focus and selection when only the header grows", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const server = await startServer(f, "viewport-editor-header");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.goto(server.url);
    await page.locator(`#side [data-action="nav"][data-view="file"][data-path="${FILE}"]`).first().click();
    await page.locator(`#main .file-section[data-file="${FILE}"] .diff.full`).waitFor();
    await page.locator(`#main .file-section[data-file="${FILE}"] button[data-action="open"][data-key="file:${FILE}"]`).click();
    const field = page.locator(`#main textarea[data-composer="file:${FILE}"]`);
    await field.focus();
    const draft = "Keep writing about this file";
    await page.keyboard.type(draft);
    await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(5, 12, "backward"));
    const editor = () => page.evaluate(() => {
        const el = document.activeElement;
        return el instanceof HTMLTextAreaElement
            ? { key: el.dataset.composer ?? "", value: el.value, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection }
            : null;
    });
    const expected = { key: `file:${FILE}`, value: draft, start: 5, end: 12, direction: "backward" };
    assert.deepEqual(await editor(), expected);
    const position = await watchAnchor(page, "focused-editor");
    // A background render first records the typed draft, so the header-only update below leaves the main pane's markup unchanged.
    const primed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/state");
    f.service.changed(f.reviewId, "store");
    await (await primed).finished();
    await settle(f, page, position);
    const kept = await field.elementHandle();
    const [initial] = await position.samples();
    const start = initial.offset;
    assert.ok(start !== null && start >= 0 && start < 600, `the editor starts on screen at ${start}`);
    const paneTop = () => page.evaluate(() => document.querySelector<HTMLElement>("#main")?.getBoundingClientRect().top ?? 0);
    const top = await paneTop();
    assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>("#main")?.scrollTop), 0,
        "the view is at its top, where no line being read is kept in place");
    const longer = "A longer review title that wraps while the current file stays unchanged. ".repeat(4);
    await f.service.store.updateReview(f.reviewId, (review) => {
        assert.ok(review);
        review.title = longer;
        return { review };
    });
    f.service.changed(f.reviewId, "store");
    await page.waitForFunction((title) => document.querySelector("#top .title")?.textContent === title, longer);
    await settle(f, page, position);
    assert.ok(await kept.evaluate((el) => el.isConnected), "a header-only update keeps the editor's DOM");
    assert.ok(await paneTop() > top + 1, "the wrapped title moves the main pane down");
    const samples = await position.samples();
    assert.deepEqual(samples.filter((s) => s.offset === null || Math.abs(s.offset - start) > 1).slice(0, 10), [],
        `the focused editor left its screen coordinate ${start} in ${samples.length} samples`);
    assert.deepEqual(await editor(), expected, "the editor keeps its draft, focus and selection");
    await page.keyboard.type("X");
    assert.equal((await editor())?.value, `${draft.slice(0, 5)}X${draft.slice(12)}`, "typing continues at the same selection");
});
