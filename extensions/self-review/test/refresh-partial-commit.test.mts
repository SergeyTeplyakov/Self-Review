import { test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { runGit } from "./modules.mjs";
import { FILE, fixture, launch, lines, openAnchor, settle, startServer, watchAnchor } from "./refresh-harness.mjs";

test("a draft stays beside an added line committed while another nearby edit remains pending", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const added = "// a newly added line";
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(249, 0, added);
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "partial-commit-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    await page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: added }) }).locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep this draft");
    const originalRevision = (await f.service.getReview(reviewId)).currentRevisionId;
    const position = await watchAnchor(page, "focused-editor");
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "add", FILE]);
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "add line"]);
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(249, 0, added);
        l[251] = "// another pending edit";
    }));
    await f.service.refresh(reviewId);
    await settle(pending, page, position);
    const result = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLTextAreaElement)) return null;
        let row = el.closest("tr.inline")?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        return {
            text: row?.querySelector("td.code")?.textContent ?? null,
            value: el.value,
            revision: el.closest<HTMLElement>(".composer")?.dataset.revision ?? "",
        };
    });
    assert.deepEqual(result, { text: added, value: "Keep this draft", revision: originalRevision });
});

test("an empty active editor reattaches to its added line after the commit is undone", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const added = "// a newly added line";
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(249, 0, added);
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "undo-commit-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    await page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: added }) }).locator("td.ln").nth(1).click();
    const originalRevision = (await f.service.getReview(reviewId)).currentRevisionId;
    const position = await watchAnchor(page, "focused-editor");
    const initial = await position.samples();
    const start = initial[0]?.offset;
    assert.ok(start !== null && start !== undefined);

    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "add", FILE]);
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "add line"]);
    await f.service.refresh(reviewId);
    await settle(pending, page, position);
    const beforeUndo = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>("#main");
        return main && document.activeElement instanceof HTMLTextAreaElement
            ? document.activeElement.getBoundingClientRect().top - main.getBoundingClientRect().top : null;
    });
    assert.ok(beforeUndo !== null, "the empty editor remains focused while its line is committed");
    const beforeUndoSamples = (await position.samples()).length;
    await runGit(f.repo, ["reset", "--soft", "HEAD^"]);
    await f.service.refresh(reviewId);
    await settle(pending, page, position);

    const result = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLTextAreaElement)) return null;
        let row = el.closest("tr.inline")?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        const main = document.querySelector<HTMLElement>("#main");
        return {
            text: row?.querySelector("td.code")?.textContent ?? null,
            value: el.value,
            revision: el.closest<HTMLElement>(".composer")?.dataset.revision ?? "",
            top: main ? el.getBoundingClientRect().top - main.getBoundingClientRect().top : null,
        };
    });
    assert.equal(result?.text, added, "the editor returns beside its line");
    assert.equal(result?.value, "");
    assert.equal(result?.revision, originalRevision);
    assert.ok(result && result.top !== null && Math.abs(result.top - beforeUndo) <= 1,
        "the editor keeps its screen coordinate through the undo");
    assert.deepEqual((await position.samples()).slice(beforeUndoSamples).filter((sample) => sample.offset === null
        || Math.abs(sample.offset - beforeUndo) > 1).slice(0, 10), [], "the focused editor stays in place during the undo refresh");
});

test("an active draft on a committed context line reattaches after a soft reset", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const added = "// a newly committed line";
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(249, 0, added);
    }));
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "add", FILE]);
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "add line"]);
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(249, 0, added);
        l[250] = "// a nearby pending edit";
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "soft-reset-context-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    const contextRow = page.locator("#main tr.row.ctx").filter({ has: page.locator("td.code", { hasText: added }) });
    await contextRow.locator("td.ln").nth(1).click();
    await page.locator("#main textarea:focus").waitFor();
    await page.keyboard.type("Keep this draft");
    const originalRevision = (await f.service.getReview(reviewId)).currentRevisionId;
    const position = await watchAnchor(page, "focused-editor");
    const beforeReset = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>("#main");
        return main && document.activeElement instanceof HTMLTextAreaElement
            ? document.activeElement.getBoundingClientRect().top - main.getBoundingClientRect().top : null;
    });
    assert.ok(beforeReset !== null);
    const beforeResetSamples = (await position.samples()).length;

    await runGit(f.repo, ["reset", "--soft", "HEAD^"]);
    await f.service.refresh(reviewId);
    await settle(pending, page, position);

    const result = await page.evaluate(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLTextAreaElement)) return null;
        let row = el.closest("tr.inline")?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        const main = document.querySelector<HTMLElement>("#main");
        return {
            text: row?.querySelector("td.code")?.textContent ?? null,
            value: el.value,
            revision: el.closest<HTMLElement>(".composer")?.dataset.revision ?? "",
            top: main ? el.getBoundingClientRect().top - main.getBoundingClientRect().top : null,
        };
    });
    assert.equal(result?.text, added, "the editor returns beside the unchanged line");
    assert.equal(result?.value, "Keep this draft");
    assert.equal(result?.revision, originalRevision);
    assert.ok(result && result.top !== null && Math.abs(result.top - beforeReset) <= 1,
        "the editor keeps its screen coordinate through the reset");
    assert.deepEqual((await position.samples()).slice(beforeResetSamples).filter((sample) => sample.offset === null
        || Math.abs(sample.offset - beforeReset) > 1).slice(0, 10), [], "the focused editor stays in place during the reset refresh");
});

test("a deleted committed addition does not move its draft to an identical context line", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const repeated = "// repeated committed line";
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(99, 0, repeated);
        l.splice(249, 0, repeated);
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "deleted-committed-addition-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    const repeatedRows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: repeated }) });
    await repeatedRows.nth(0).locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep this draft");
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "add", FILE]);
    await runGit(f.repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "add repeated lines"]);
    await f.put(FILE, lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l.splice(99, 0, repeated);
        l.splice(249, 0, repeated);
        const first = l.indexOf(repeated);
        assert.notEqual(first, -1);
        l.splice(first, 1);
        const remaining = l.indexOf(repeated);
        assert.notEqual(remaining, -1);
        l[remaining + 1] = "// a pending edit beside the other occurrence";
    }));
    const position = await watchAnchor(page, "focused-editor");
    await f.service.refresh(reviewId);
    await settle(pending, page, position);
    await page.locator("#main tr.row.del").filter({ has: page.locator("td.code", { hasText: repeated }) }).waitFor();
    assert.equal(await page.locator("#main tr.row.ctx").filter({ has: page.locator("td.code", { hasText: repeated }) }).count(), 1);

    const result = await page.evaluate(() => {
        const editor = document.activeElement;
        if (!(editor instanceof HTMLTextAreaElement)) return null;
        const inline = editor.closest("tr.inline");
        let row = inline?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        return {
            value: editor.value,
            attachedText: row?.querySelector("td.code")?.textContent ?? null,
        };
    });
    assert.ok(result, "the draft remains available after the refresh");
    assert.equal(result.value, "Keep this draft");
    assert.equal(result.attachedText, null, "the draft is not attached to the unrelated identical line");
});

test("a draft with one-sided context does not choose between adjacent duplicate lines at EOF", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const added = "// repeated line at EOF";
    await f.put(FILE, lines((l) => {
        l.push("const a = 1;", "const b = 2;", "const c = 3;", added);
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "eof-duplicate-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    const targetRows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: added }) });
    await targetRows.locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep this draft");

    await f.put(FILE, lines((l) => {
        l.push("const a = 1;", "const b = 2;", "const c = 3;", added, added);
    }));
    const position = await watchAnchor(page, "focused-editor");
    await f.service.refresh(reviewId);
    await settle(pending, page, position);
    assert.equal(await targetRows.count(), 2);

    const result = await page.evaluate(() => {
        const editor = document.activeElement;
        if (!(editor instanceof HTMLTextAreaElement)) return null;
        const inline = editor.closest("tr.inline");
        let row = inline?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        return {
            value: editor.value,
            attachedLineNumber: row instanceof HTMLTableRowElement ? row.cells[1]?.textContent ?? null : null,
        };
    });
    assert.ok(result, "the draft remains available after the refresh");
    assert.equal(result.value, "Keep this draft");
    assert.equal(result.attachedLineNumber, null, "one-sided context cannot select either adjacent copy");
});

test("a distant adjacent duplicate pair does not make a unique EOF anchor ambiguous", { timeout: 300_000 }, async (t) => {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture();
    const target = "// unique EOF target";
    await f.put(FILE, lines((l) => {
        l.push("const a = 1;", "const b = 2;", "const c = 3;", target);
    }));
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "distant-duplicate-editor");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    const targetRows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: target }) });
    await targetRows.locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep this draft");

    await f.put(FILE, lines((l) => {
        l.splice(99, 0, target, target);
        l.push("const a = 1;", "const b = 2;", "const c = 3;", target);
    }));
    const position = await watchAnchor(page, "focused-editor");
    await f.service.refresh(reviewId);
    await settle(pending, page, position);
    assert.equal(await targetRows.count(), 3);

    const result = await page.evaluate(() => {
        const editor = document.activeElement;
        if (!(editor instanceof HTMLTextAreaElement)) return null;
        const inline = editor.closest("tr.inline");
        let row = inline?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        return {
            value: editor.value,
            attachedText: row?.querySelector("td.code")?.textContent ?? null,
        };
    });
    assert.ok(result, "the draft remains available after the refresh");
    assert.equal(result.value, "Keep this draft");
    assert.equal(result.attachedText, target, "the highest-scoring unique candidate remains selected");
    const attachedRowIndex = await page.evaluate(() => {
        const editor = document.activeElement;
        if (!(editor instanceof HTMLTextAreaElement)) return null;
        let row = editor.closest("tr.inline")?.previousElementSibling;
        while (row && !row.matches("tr.row")) row = row.previousElementSibling;
        return row instanceof HTMLTableRowElement ? row.rowIndex : null;
    });
    const eofRowIndex = await targetRows.nth(2).evaluate((row) => (row as HTMLTableRowElement).rowIndex);
    assert.equal(attachedRowIndex, eofRowIndex, "the editor stays on the EOF occurrence rather than the distant pair");
});
