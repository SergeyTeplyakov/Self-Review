import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { FILE, fixture, launch, startServer } from "./refresh-harness.mjs";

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
    // The folder list updates before the selected commit's paths have reloaded.
    await page.locator(`#side [data-view="file"][data-path="${FILE}"]`).waitFor({ state: "attached" });
    assert.ok(await input?.evaluate(el => el === document.activeElement && el instanceof HTMLInputElement && el.selectionStart === 3));
    const side = page.locator("#side");
    const top = await page.locator("#file-menu").evaluate(el => el.getBoundingClientRect().top);
    await side.evaluate(el => {
        const trigger = el.querySelector('[data-menu="filter"]')!;
        el.style.height = `${trigger.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 10}px`;
        el.scrollTop = 10;
    });
    await page.waitForFunction(y => document.querySelector("#file-menu")?.getBoundingClientRect().top === y - 10, top);
    assert.ok(await side.evaluate(el => {
        el.style.height = "32px";
        el.scrollTop = el.scrollHeight;
        return el.querySelector('[data-menu="filter"]')!.getBoundingClientRect().bottom <= el.getBoundingClientRect().top;
    }));
    await query.waitFor({ state: "hidden" });
});
