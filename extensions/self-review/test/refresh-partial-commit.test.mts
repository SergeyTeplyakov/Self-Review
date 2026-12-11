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
