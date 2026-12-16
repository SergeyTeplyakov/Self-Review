import { test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Delivery, startReviewServer } from "./modules.mjs";
import { FILE, fixture, launch } from "./refresh-harness.mjs";

test("returning to a file restores each unsent line draft for editing, discard or a single send", async t => {
    const browser = await launch();
    if (!browser) return t.skip("No Chromium-based browser is available.");
    const f = await fixture();
    const file = "src/other.ts";
    await f.put(file, "first\nsecond\nthird\n");
    const delivery = new Delivery({ service: f.service, send: async () => "sent" });
    const deliveries = t.mock.method(delivery, "deliver");
    const server = await startReviewServer({
        instanceId: "inline-draft", getReviewId: () => f.reviewId, service: f.service, delivery,
        webRoot: fileURLToPath(new URL("../dist/web/", import.meta.url)),
        findPullRequest: async () => null,
    });
    t.after(async () => {
        await browser.close();
        await server.close();
        await rm(f.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    const page = await browser.newPage();
    await page.goto(server.url);
    const visit = async (path: string) => {
        await page.locator(`#side [data-view="file"][data-path="${path}"]`).first().click();
        await page.locator(`#main [data-file="${path}"]`).waitFor();
    };
    const composer = (line: number) => page.locator(`#main tr.inline .composer[data-kind="line"][data-start="${line}"]`);
    await visit(FILE);
    const deleted = page.locator("#main tr.row.del").first();
    await page.locator("#main .diff.full tr.row td.ln:first-child").filter({ hasText: /^19$/ }).click();
    await deleted.locator("td.ln").first().click({ modifiers: ["Shift"] });
    await composer(19).locator("textarea").fill("mixed selection");
    const afterDeletion = () => composer(19).evaluate(el => el.closest("tr")?.previousElementSibling?.matches("tr.del"));
    assert.equal(await afterDeletion(), true);
    await visit(file);
    await visit(FILE);
    assert.equal(await afterDeletion(), true, "the resumed mixed range stays below the deletion");
    assert.equal(await composer(19).getAttribute("data-side"), "new");
    assert.equal(await composer(19).getAttribute("data-end"), "19");
    const revision = await composer(19).getAttribute("data-revision");
    await visit(file);
    await f.put(file, "first\nsecond\nthird\nfourth\n");
    await page.locator("#main td.code").filter({ hasText: /^fourth$/ }).waitFor();
    await visit(FILE);
    assert.equal(await afterDeletion(), true);
    assert.equal(await composer(19).getAttribute("data-revision"), revision);
    assert.equal(await composer(19).locator("textarea").inputValue(), "mixed selection");
    assert.match(await composer(19).innerText(), /\bDraft\b/);
    assert.ok((await composer(19).locator("..").innerText()).includes(`original location in ${revision}`));
    await composer(19).getByRole("button", { name: "Discard" }).click();
    await visit(file);
    await page.locator("#main tr.row").nth(2).locator("td.ln").nth(1).click();
    for (const line of [1, 2]) {
        await page.locator("#main tr.row").nth(line - 1).locator("td.ln").nth(1).click();
        assert.equal(await composer(3).count(), 0, "an untouched editor is not a draft");
        await composer(line).locator("textarea").fill(`draft ${line}`);
    }
    await visit(FILE);
    assert.equal(await page.locator('.composer[data-kind="line"]').count(), 0);
    await visit(file);
    assert.equal((await f.service.getReview(f.reviewId)).threads.length, 0);
    assert.equal(deliveries.mock.callCount(), 0);
    for (const line of [1, 2]) {
        assert.equal(await composer(line).count(), 1);
        assert.match(await composer(line).innerText(), /\bDraft\b/);
        assert.equal(await composer(line).locator("textarea").inputValue(), `draft ${line}`);
        assert.equal(await composer(line).evaluate(el => el.closest("tr")?.previousElementSibling?.querySelector("td.code")?.textContent), line === 1 ? "first" : "second");
    }
    await composer(2).getByRole("button", { name: "Discard" }).click();
    await page.locator("#main tr.row").first().locator("td.ln").nth(1).click();
    assert.equal(await composer(1).count(), 1, "reselecting the line does not duplicate the draft");
    assert.equal(await composer(1).locator("textarea").inputValue(), "draft 1");
    await visit(FILE);
    await visit(file);
    await composer(1).locator("textarea").fill("edited first");
    await composer(1).getByRole("button", { name: /^(Comment|Send now)$/ }).click();
    await page.locator("#main [data-thread-id]").first().waitFor();
    await visit(FILE);
    await visit(file);
    assert.equal(await page.locator('.composer[data-kind="line"]').count(), 0);
    const { threads } = await f.service.getReview(f.reviewId);
    assert.deepEqual(threads.map(thread => thread.messages.map(m => m.body)), [["edited first"]]);
    assert.equal(deliveries.mock.callCount(), 1);
    assert.equal((await deliveries.mock.calls[0].result)?.delivered, true);
});
