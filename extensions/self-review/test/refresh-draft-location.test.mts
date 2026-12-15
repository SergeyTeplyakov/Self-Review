import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { runGit } from "./modules.mjs";
import { FILE, fixture, launch, lines, openAnchor, settle, startServer, watchAnchor } from "./refresh-harness.mjs";

async function pendingDraft(t: TestContext, source: string, shared?: (lines: string[]) => void) {
    const browser = await launch();
    if (!browser) {
        t.skip("No Chromium-based browser is available.");
        return;
    }
    const f = await fixture(shared);
    await f.put(FILE, source);
    const reviewId = await f.service.ensureReview({ repoPath: f.repo, base: "main", scope: "pending" });
    const pending = { ...f, reviewId };
    const server = await startServer(pending, "refresh-draft-location");
    t.after(async () => {
        await browser.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await openAnchor(page, server.url);
    return { page, pending };
}

test("reverting one of two identical replacements does not attach its draft to the other hunk", async (t) => {
    const shared = (l: string[]) => { l[149] = l[299] = "// original"; };
    const source = (first: boolean) => lines((l) => {
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
        l[149] = first ? "// replacement" : "// original";
        l[299] = "// replacement";
    });
    const opened = await pendingDraft(t, source(true), shared);
    if (!opened) return;
    const { page, pending } = opened;
    const changes = page.locator(`#main button[data-action="open"][data-key^="change:${FILE}:"]`);
    assert.equal(await changes.count(), 2);
    await changes.first().click();
    await page.keyboard.type("Keep my first change draft");
    const position = await watchAnchor(page, "focused-editor");
    await pending.put(FILE, source(false));
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    assert.equal(await changes.count(), 1);
    const editor = page.locator("#main textarea:focus");
    assert.equal(await editor.inputValue(), "Keep my first change draft");
    assert.equal(await editor.evaluate(el => !!el.closest(".hunk-threads")), false);
});

test("a focused folder draft returns beside its file after committing and undoing the last pending change", async (t) => {
    const opened = await pendingDraft(t, lines(l => { l[249] = "// pending edit"; }));
    if (!opened) return;
    const { page, pending } = opened;
    const folder = page.locator('#side [data-action="nav"][data-view="folder"][data-path="src"]');
    await folder.click();
    await page.locator(`#main .file-section button[data-action="open"][data-key="file:${FILE}"]`).click();
    await page.keyboard.type("Keep my folder draft");
    const position = await watchAnchor(page, "focused-editor");
    await pending.commitFile("commit the last pending file");
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    const editor = page.locator("#main textarea:focus");
    assert.equal(await editor.inputValue(), "Keep my folder draft");
    assert.equal(await page.locator("#main .file-section").count(), 0);

    await runGit(pending.repo, ["reset", "--soft", "HEAD^"]);
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    assert.equal(await editor.inputValue(), "Keep my folder draft");
    assert.equal(await editor.evaluate(el => el.closest<HTMLElement>(".file-section")?.dataset.file), FILE);
    assert.equal(await folder.evaluate(el => el.classList.contains("active")), true);
});

test("a shared brace does not move a deleted addition's draft to another insertion site", async (t) => {
    const shared = (l: string[]) => { l[149] = l[299] = "}"; };
    const added = "return result;";
    const source = (first: boolean) => lines(l => {
        shared(l);
        l.splice(299, 0, added);
        if (first) l.splice(149, 0, added);
    });
    const opened = await pendingDraft(t, source(true), shared);
    if (!opened) return;
    const { page, pending } = opened;
    const rows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: added }) });
    assert.equal(await rows.count(), 2);
    await rows.first().locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep my first insertion draft");
    const position = await watchAnchor(page, "focused-editor");
    await pending.put(FILE, source(false));
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    assert.equal(await rows.count(), 1);
    const editor = page.locator("#main textarea:focus");
    assert.equal(await editor.inputValue(), "Keep my first insertion draft");
    assert.equal(await editor.evaluate(el => !!el.closest("tr.inline")), false);
});

test("inserting a block immediately before a unique EOF addition preserves its draft and screen position", async (t) => {
    const source = (extra: string[]) => lines(l => l.push("A", "B", "C", ...extra, "X"));
    const opened = await pendingDraft(t, source([]));
    if (!opened) return;
    const { page, pending } = opened;
    const row = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: /^X$/ }) });
    await row.locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep my EOF draft");
    const position = await watchAnchor(page, "focused-editor");
    const [{ offset }] = await position.samples();
    assert.ok(offset !== null && offset > 0);
    await pending.put(FILE, source(["D", "E", "F"]));
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    const editor = page.locator("#main textarea:focus");
    assert.equal(await editor.inputValue(), "Keep my EOF draft");
    assert.equal(await editor.evaluate(el => el.closest("tr.inline")?.previousElementSibling?.querySelector("td.code")?.textContent), "X");
    assert.ok((await position.samples()).every(s => s.offset !== null && Math.abs(s.offset - offset) <= 1));
});

test("a draft stays beside a surviving addition when adjacent base lines are deleted or replaced", async (t) => {
    const target = "// surviving addition";
    const source = (remove: number, ...replacement: string[]) => lines(l => l.splice(250, remove, target, ...replacement));
    const opened = await pendingDraft(t, source(0));
    if (!opened) return;
    const { page, pending } = opened;
    const row = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: target }) });
    await row.locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep my draft beside the addition");
    const position = await watchAnchor(page, "focused-editor");
    for (const [label, updated] of [["delete the next base line", source(1)], ["replace two base lines", source(2, "// replacement")]]) {
        await pending.put(FILE, updated);
        await pending.service.refresh(pending.reviewId);
        await settle(pending, page, position);
        const editor = page.locator("#main textarea:focus");
        assert.equal(await editor.inputValue(), "Keep my draft beside the addition");
        assert.equal(await editor.evaluate(el => el.closest("tr.inline")?.previousElementSibling?.querySelector("td.code")?.textContent), target, label);
    }
});

test("one trailing neighbor cannot distinguish an added line from its new adjacent copy", async (t) => {
    const target = "// target";
    const source = (copy: boolean) => lines(l => l.push("A", "B", "C", ...(copy ? [target] : []), target, "Y"));
    const opened = await pendingDraft(t, source(false));
    if (!opened) return;
    const { page, pending } = opened;
    const rows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: target }) });
    await rows.locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep my original draft");
    const position = await watchAnchor(page, "focused-editor");
    await pending.put(FILE, source(true));
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    assert.equal(await rows.count(), 2);
    const editor = page.locator("#main textarea:focus");
    assert.equal(await editor.inputValue(), "Keep my original draft");
    assert.equal(await editor.evaluate(el => el.closest("tr.inline")?.previousElementSibling?.querySelector("td.code")?.textContent ?? null), null);
});

test("a draft on the second of two identical additions keeps its place when the pair stays intact", async (t) => {
    const target = "// same";
    const source = (extra: string[]) => lines(l => l.push("A", ...extra, target, target, "Y"));
    const opened = await pendingDraft(t, source([]));
    if (!opened) return;
    const { page, pending } = opened;
    const rows = page.locator("#main tr.row.add").filter({ has: page.locator("td.code", { hasText: target }) });
    await rows.nth(1).locator("td.ln").nth(1).click();
    await page.keyboard.type("Keep the second copy");
    const position = await watchAnchor(page, "focused-editor");
    await pending.put(FILE, source(["B", "C", "D"]));
    await pending.service.refresh(pending.reviewId);
    await settle(pending, page, position);
    assert.equal(await rows.count(), 2);
    assert.equal(await rows.nth(1).locator("xpath=following-sibling::*[1]").locator("textarea:focus").inputValue(), "Keep the second copy");
});
