// Exercises the opt-in layouts against a real panel; fixture scenarios never write review data.
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import type { AgentReviewRun, Review } from "../../extensions/self-review/types/review.js";

const panel = process.env.SELF_REVIEW_URL;
const output = process.env.SELF_REVIEW_OUTPUT;
assert.ok(panel && output, "Set SELF_REVIEW_URL and SELF_REVIEW_OUTPUT.");
const url = new URL(panel);
url.searchParams.set("variant", "dense");
const stateUrl = new URL(url);
stateUrl.pathname = "/api/state";
const response = await fetch(stateUrl);
assert.ok(response.ok, `Panel state: HTTP ${response.status}`);
const baseline: { review: Review; extensionVersion: { buildId: string }; [key: string]: unknown } = await response.json();
assert.ok(baseline.review?.agentReviews?.length);
const expectedRun = "ar-427df165-36de-4847-8ec8-e97a966b4211";
const realRun = baseline.review.agentReviews.find((r) => r.runId === expectedRun);
assert.ok(realRun, "The real design evaluation run must be present.");
const variants = ["brief", "workbench", "scorecard"] as const;
const errors: string[] = [];
const writes: string[] = [];
const checks: string[] = [];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const livePages = new Set<Page>();
async function pageFor(fixture?: typeof baseline) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: "dark" });
    livePages.add(page);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
        if (request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    if (process.argv.includes("--checkout-assets")) {
        await page.route(`${url.origin}/**`, async (route) => {
            const pathname = new URL(route.request().url()).pathname;
            if (pathname.startsWith("/api/")) return route.fallback();
            const asset = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
            if (asset.includes("..")) return route.abort();
            const file = path.join(process.cwd(), "extensions", "self-review", "dist", "web", asset);
            const body = await readFile(file);
            await route.fulfill({ body, contentType: asset.endsWith(".html") ? "text/html" : asset.endsWith(".css") ? "text/css" : asset.endsWith(".svg") ? "image/svg+xml" : "text/javascript" });
        });
    }
    if (fixture) {
        await page.route("**/api/state*", (route) => route.fulfill({ json: fixture }));
    }
    await page.goto(url.href);
    await page.locator(".rd-lab").waitFor();
    if (!fixture) await page.locator("[data-design-run]").selectOption(expectedRun);
    return page;
}
const action = (page: Page, name: string, value: string) =>
    page.locator(`[data-action="design-${name}"][data-value="${value}"]`).last().click();
async function layout(page: Page, variant: string) {
    await action(page, "variant", variant);
    await page.locator(`.rd-lab[data-design="${variant}"]`).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("variant"), variant);
}
async function fits(page: Page) {
    const painted = () => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    // Read related geometry in one browser turn: provider updates can replace the entire main DOM.
    const geometry = () => page.evaluate(() => {
        const main = document.querySelector<HTMLElement>("#main")!;
        const bar = document.querySelector(".rd-switcher")!.getBoundingClientRect();
        return { width: main.clientWidth, scrollWidth: main.scrollWidth, x: bar.x, y: bar.y, right: bar.right, bottom: bar.bottom,
            viewportWidth: innerWidth, viewportHeight: innerHeight };
    });
    await painted();
    const before = await geometry();
    assert.ok(before.scrollWidth <= before.width + 1, "no main-pane horizontal overflow");
    assert.ok(before.x >= 0 && before.y >= 0 && before.right <= before.viewportWidth + 1 && before.bottom <= before.viewportHeight,
        `switcher stays within the viewport: ${JSON.stringify(before)}`);
    await page.locator("#main").evaluate((el) => el.scrollTop = el.scrollHeight);
    await painted();
    const after = await geometry();
    assert.ok(after.y >= 0 && after.bottom <= after.viewportHeight, `switcher remains visible after scrolling: ${JSON.stringify(after)}`);
    await page.locator("#main").evaluate((el) => el.scrollTop = 0);
}
// The default layout: everything the checklist asks for is readable without a click.
async function denseChecks(page: Page, output: string) {
    await layout(page, "dense");
    await action(page, "filter", "all");
    const head = await page.locator(".rd-dense-head").innerText();
    for (const expected of [/review complete/i, /0\/10/, /Bugs: 10/, /9 Required/, /1 Optional/, /Simplification: Not estimated/i,
        /Total AI credits: 824\s+Duration: 12m 9s$/]) assert.match(head, expected);
    assert.doesNotMatch(head, /Quality:|Revision:|agreed|100%/i);
    const table = page.locator(".rd-mtable");
    const modelRows = table.locator("tbody tr").filter({ has: page.locator(".rd-model-btn") });
    assert.equal(await modelRows.count(), 3);
    for (const row of await modelRows.all()) {
        const cells = await row.locator("th, td").allInnerTexts();
        assert.match(cells[3]!, /^\d+\/\d+/, "per-model usefulness");
        assert.ok(await row.locator('.rd-bar i[data-kind="useful"]').count(), "usefulness bar");
        assert.match(cells[6]!, /\d+m \d+s|\d+s/, "per-model time");
        assert.notEqual(cells[7]!.trim(), "—", "per-model AI credits");
    }
    const tableText = await table.innerText();
    for (const expected of [/Consensus\s+13 proposals → 11 distinct → 10 kept/, /Root\s+Starts the sub-sessions/, /Total\b/]) assert.match(tableText, expected);
    assert.match(await table.locator("tr.rd-total").innerText(), /12m 9s.*824/s, "wall-clock and total credits reconcile in the total row");
    assert.equal(await page.locator(".rd-issue").count(), 10);
    assert.deepEqual(await page.locator(".rd-sev-group > h3").allInnerTexts(), ["Required · 9", "Optional · 1"]);
    assert.equal(await page.locator(".rd-lab select").count(), 1, "the review picker is the only dropdown");
    const rows = await page.locator(".rd-issue").evaluateAll((buttons) => buttons.map((row) => ({
        priority: row.querySelectorAll(".rd-severity").length, criticality: row.querySelector("[data-criticality]")?.textContent,
        confidence: !!row.querySelector("[data-level]"), models: row.querySelectorAll(".rd-chip").length,
        file: row.querySelector(".rd-path")?.textContent ?? "", height: row.getBoundingClientRect().height,
    })));
    assert.equal(rows.length, 10);
    assert.match(await page.locator(".rd-critcounts").innerText(), /^Criticality: not rated$/, "one header note replaces per-row placeholders");
    for (const row of rows) {
        assert.equal(row.priority, 1);
        assert.equal(row.criticality, undefined, "old runs do not acquire criticality ratings or per-row placeholders");
        assert.ok(row.confidence && row.models > 0, "confidence and proposing models");
        assert.match(row.file, /extensions\/self-review\/src\//);
        assert.ok(row.height > 0 && row.height <= 100, `rows stay compact: ${row.file} was ${row.height}px`);
    }
    assert.equal(await page.locator(".rd-log[open]").count(), 0, "supporting records start collapsed");
    await fits(page);
    await page.screenshot({ path: path.join(output, "design-dense-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });
    await page.screenshot({ path: path.join(output, "design-dense-light.png") });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator(".rd-issue").first().click();
    const detail = page.locator(".rd-detail");
    assert.ok(await detail.locator(".rd-code pre").isVisible());
    assert.ok(await detail.locator(".rd-detail-top .rd-tag").count() >= 2);
    await page.screenshot({ path: path.join(output, "design-dense-detail.png") });
    await page.locator(".rd-issue").first().click();
    const filterModel = (model: string) => page.locator(`.rd-model-btn[aria-label="Filter findings by ${model}"]`);
    await filterModel("mai-code-2").click();
    assert.equal(await page.locator(".rd-issue").count(), 3);
    assert.equal(await filterModel("mai-code-2").evaluate((el) => document.activeElement === el), true, "the clicked model keeps focus");
    await filterModel("mai-code-2").click();
    assert.equal(await page.locator(".rd-issue").count(), 10);
    await page.locator(".rd-log > summary").click();
    assert.equal(await page.locator('.rd-log details[data-history-key^="rd-coverage:"][open]').count(), 0);
    assert.equal(await page.locator('.rd-log details[data-history-key^="rd-coverage:"]').count(), 3);
    await page.locator(".rd-log > summary").click();
    assert.equal(await page.locator(".rd-opportunity").count(), 2);
    for (const width of [900, 600, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await fits(page);
        assert.ok(await page.locator(".rd-dense-models .rd-table-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `per-model time and credits are visible without scrolling at ${width}px`);
        await page.screenshot({ path: path.join(output, `design-dense-${width}.png`) });
        await page.locator(".rd-issue").first().click();
        assert.ok(await page.locator(".rd-detail").isVisible());
        await fits(page);
        await page.locator(".rd-close").click();
    }
    await page.setViewportSize({ width: 1440, height: 1100 });
    checks.push("dense: header, per-model usefulness/time/credits, severity groups, row metadata, model filter, collapsed log, 4 widths");
}
try {
    const page = await pageFor();
    await denseChecks(page, output);
    for (const variant of variants) {
        await layout(page, variant);
        await action(page, "tab", "findings");
        await action(page, "filter", "all");
        assert.equal(await page.locator(".rd-issue").count(), 10);
        assert.equal(await page.locator('.rd-issue [data-severity="required"]').count(), 9);
        assert.equal(await page.locator('.rd-issue [data-severity="optional"]').count(), 1);
        assert.match(await page.locator(".rd-meta").innerText(), /12m 9s elapsed.*824 AI credits/s);
        for (const row of await page.locator(".rd-issue").all()) {
            assert.match(await row.locator(".rd-path").innerText(), /extensions\/self-review\/src\//);
        }
        await fits(page);
        await page.screenshot({ path: path.join(output, `design-${variant}-dark.png`) });
        await page.emulateMedia({ colorScheme: "light" });
        await page.screenshot({ path: path.join(output, `design-${variant}-light.png`) });
        await page.emulateMedia({ colorScheme: "dark" });
        await page.locator(".rd-issue").first().click();
        const detail = page.locator(".rd-detail");
        assert.ok(await detail.locator(".rd-code pre").isVisible());
        assert.match(await detail.locator(".rd-fix").innerText(), /Fix reported/);
        assert.equal(await detail.locator("details[open]").count(), 0);
        assert.equal(await detail.evaluate((el) => document.activeElement === el), true, "selection focuses the issue");
        await detail.locator("summary").filter({ hasText: "Verification reported" }).click();
        await page.screenshot({ path: path.join(output, `design-${variant}-detail.png`) });
        await page.emulateMedia({ colorScheme: "light" });
        await page.screenshot({ path: path.join(output, `design-${variant}-detail-light.png`) });
        await page.emulateMedia({ colorScheme: "dark" });
        await action(page, "tab", "models");
        assert.equal(await page.locator(".rd-models tbody tr").count(), 3);
        const rows = await page.locator(".rd-models tbody tr").allTextContents();
        assert.ok(rows.every((row) => /\dm/.test(row)), "each real reviewer has time");
        assert.ok(!rows.some((row) => row.includes("Supported")), "agreement is not discovery");
        await page.screenshot({ path: path.join(output, `design-${variant}-models.png`) });
        await action(page, "model", "mai-code-2");
        assert.equal(await page.locator(".rd-issue").count(), 3);
        await action(page, "model", "");
        await action(page, "filter", "open");
        assert.equal(await page.locator(".rd-issue").count(), 0);
        await action(page, "filter", "reported");
        assert.equal(await page.locator(".rd-issue").count(), 10);
        await action(page, "tab", "audit");
        assert.equal(await page.locator('details[data-history-key^="rd-coverage:"][open]').count(), 0);
        await action(page, "tab", "simplifications");
        assert.equal(await page.locator(".rd-opportunity").count(), 2);
        assert.match(await page.locator(".rd-simplification-state").innerText(), /Impact not measured/);
        await action(page, "tab", "findings");
        await action(page, "filter", "all");
        for (const width of [900, 600, 390]) {
            await page.setViewportSize({ width, height: 1000 });
            await fits(page);
            await page.screenshot({ path: path.join(output, `design-${variant}-${width}.png`) });
            await page.locator(".rd-issue").first().click();
            assert.ok(await page.locator(".rd-detail").isVisible());
            await fits(page);
            await page.locator(".rd-close").click();
            assert.ok(await page.locator(".rd-issue").first().isVisible());
        }
        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.reload();
        await page.locator(`.rd-lab[data-design="${variant}"]`).waitFor();
        await page.locator("[data-design-run]").selectOption(expectedRun);
        checks.push(`${variant}: real findings, severity, code/fix, cost/time, model filters, collapsed diagnostics, 4 widths, reload`);
    }
    await layout(page, "scorecard");
    await page.locator(".rd-funnel .rd-metric").last().click();
    assert.equal(await page.locator(".rd-issue").count(), 0, "Still open drills into open findings");
    await layout(page, "brief");
    await page.locator('.rd-switcher [aria-pressed="true"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.locator('.rd-lab[data-design="workbench"]').waitFor();
    await page.locator("[data-design-run]").focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(new URL(page.url()).searchParams.get("variant"), "workbench", "arrows don't switch variants within selectors");
    const earlier = baseline.review.agentReviews.find((r) => r.runId !== expectedRun);
    if (earlier) {
        await page.locator("[data-design-run]").selectOption(earlier.runId);
        assert.match(await page.locator(".rd-meta").innerText(), new RegExp(`Reviewed ${earlier.revisionId}\\b`));
        await page.locator("[data-design-run]").selectOption(expectedRun);
        assert.match(await page.locator(".rd-meta").innerText(), /Reviewed r139\b/);
    }
    await layout(page, "current");
    const currentAction = page.locator(".rd-lab [data-action]").filter({ hasNot: page.locator(".rd-switcher") });
    assert.ok(await currentAction.count());
    await page.locator('#top [data-action="refresh"]').click();
    await page.locator("#review-status").filter({ hasText: "read-only" }).waitFor();
    checks.push("Metric drilldown, keyboard switching, selector isolation and read-only API gate");

    for (const scenario of ["running", "failed", "empty", "missing-usage", "human-vote", "unresolved", "criticality", "estimated-reduction", "no-runs"] as const) {
        const fixture = structuredClone(baseline);
        const run: AgentReviewRun = structuredClone(realRun);
        fixture.review.agentReviews = [run];
        fixture.review.threads = fixture.review.threads.filter((t) => t.agentReview?.runId === run.runId);
        const first = fixture.review.threads[0]!;
        if (scenario === "running" || scenario === "failed") {
            run.state = scenario;
            run.error = scenario === "failed" ? "Design fixture: reviewer connection failed" : undefined;
        }
        if (scenario === "empty") fixture.review.threads = [];
        if (scenario === "missing-usage") { delete run.sessionUsage; delete run.reviewerUsage; }
        if (scenario === "human-vote") first.agentReview!.usefulness = "not-useful";
        if (scenario === "unresolved") { first.status = "active"; first.messages = first.messages.slice(0, 1); }
        if (scenario === "estimated-reduction") {
            fixture.review.revisions.find((r) => r.revisionId === run.revisionId)!.additions = 60;
            const agreed = run.consensus!.filter((g) => g.kind === "ponytail" && g.votes.every((v) => v.decision === "agree"));
            assert.equal(agreed.length, 2);
            agreed.forEach((g, i) => g.sources.forEach(({ model, index }) => {
                run.results.find((r) => r.model === model)!.ponytail!.benefits[index]!.lineEstimate = {
                    ranges: [{ path: "example.ts", startLine: i * 10 + 1, endLine: i * 10 + 8 }], replacementLines: 2,
                };
            }));
        }
        if (scenario === "criticality") {
            // Stored out of order so the check also covers sorting within a merge priority.
            const samples = [
                ["low", "The saved-review label repeats the file extension."],
                ["critical", "A failed save discards the previous review."],
                ["medium", "The review list stays stale until the developer reloads."],
                ["high", "Stop leaves the run reported as running forever."],
            ] as const;
            fixture.review.threads = fixture.review.threads.slice(0, samples.length);
            fixture.review.threads.forEach((thread, index) => {
                const [criticality, body] = samples[index]!;
                thread.agentReview!.criticality = criticality;
                thread.agentReview!.severity = "required";
                thread.messages[0]!.body = body;
                for (const vote of thread.agentReview!.votes ?? []) vote.criticality = criticality;
            });
        }
        if (scenario === "no-runs") { fixture.review.agentReviews = []; fixture.review.threads = []; }
        const fixturePage = await pageFor(fixture);
        if (scenario === "no-runs") {
            assert.match(await fixturePage.locator(".rd-lab").innerText(), /No review runs to display/);
            assert.ok(await fixturePage.locator(".rd-switcher").isVisible());
            await fixturePage.close();
            livePages.delete(fixturePage);
            checks.push("Read-only response fixture: no runs");
            continue;
        }
        await layout(fixturePage, "scorecard");
        const text = await fixturePage.locator(".rd-scorecard").innerText();
        if (scenario === "running" || scenario === "failed") {
            assert.equal(await fixturePage.locator(".rd-big-number").innerText(), "—");
            assert.match(text, scenario === "running" ? /Review still in progress/ : /Review did not complete/);
        }
        if (scenario === "empty") assert.match(text, /No issues published/);
        if (scenario === "missing-usage") assert.match(text, /Not recorded AI credits/);
        if (scenario === "human-vote") assert.equal(await fixturePage.locator(".rd-big-number").innerText(), "90%");
        if (scenario === "unresolved") {
            assert.match(text, /1 finding needs attention/);
            await fixturePage.locator(".rd-funnel .rd-metric").last().click();
            assert.equal(await fixturePage.locator(".rd-issue").count(), 1);
            await fixturePage.locator(".rd-issue").click();
            assert.match(await fixturePage.locator(".rd-fix").innerText(), /No implementation report is recorded/);
        }
        await layout(fixturePage, "dense");
        const denseText = await fixturePage.locator(".rd-dense").innerText();
        if (scenario === "estimated-reduction") assert.match(await fixturePage.locator(".rd-dense-head").innerText(), /Estimated 20% fewer added lines/i);
        if (scenario === "criticality") {
            assert.match(await fixturePage.locator(".rd-critcounts").innerText(), /^Criticality: 1 Critical · 1 High · 1 Medium · 1 Low$/);
            assert.deepEqual(await fixturePage.locator(".rd-issue [data-criticality]").evaluateAll((tags) => tags.map((t) => t.getAttribute("data-criticality"))),
                ["critical", "high", "medium", "low"], "rows sort by criticality within a merge priority");
            for (const [criticality, label] of [["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]] as const) {
                const row = fixturePage.locator(".rd-issue").filter({ has: fixturePage.locator(`[data-criticality="${criticality}"]`) });
                assert.match(await row.innerText(), new RegExp(`Required.*Criticality: ${label}.*high confidence`, "is"));
                await row.click();
                const detail = fixturePage.locator(".rd-detail");
                assert.equal(await detail.locator(`[data-criticality="${criticality}"]`).count(), 1);
                await detail.locator(".rd-audit > summary").click();
                assert.match(await detail.locator(".rd-audit").innerText(), new RegExp(`criticality: ${criticality}`, "i"));
                await detail.locator(".rd-close").click();
            }
        }
        if (scenario === "running") { assert.match(denseText, /review running/i); assert.doesNotMatch(denseText, /Quality:/); }
        if (scenario === "failed") { assert.match(denseText, /review failed/i); assert.doesNotMatch(denseText, /Quality:/); }
        if (scenario === "empty") assert.match(denseText, /No matching findings/);
        if (scenario === "missing-usage") {
            assert.match(denseText, /AI credits unavailable/);
            for (const row of await fixturePage.locator(".rd-mtable tbody tr").filter({ has: fixturePage.locator(".rd-model-btn") }).all()) {
                assert.equal((await row.locator("td").last().innerText()).trim(), "—", "missing billing is unknown, not zero");
            }
        }
        if (scenario === "unresolved") assert.match(await fixturePage.locator(".rd-dense-head").innerText(), /1\/10/);
        await fixturePage.screenshot({ path: path.join(output, `fixture-${scenario}.png`) });
        await fixturePage.close();
        livePages.delete(fixturePage);
        checks.push(`Read-only response fixture: ${scenario}`);
    }
    assert.deepEqual(writes, [], "prototype interactions never issue mutations");
    assert.deepEqual(errors, [], "no browser runtime errors");
    await writeFile(path.join(output, "design-lab-evaluation.json"), JSON.stringify({
        providerBuild: baseline.extensionVersion.buildId, checkoutAssets: process.argv.includes("--checkout-assets"),
        reviewedRun: expectedRun, checks, mutationRequests: writes, runtimeErrors: errors,
    }, null, 2));
    console.log(`Review design lab: ${checks.length} evaluation groups passed; no mutation requests or browser errors.`);
} catch (error) {
    await Promise.all([...livePages].map((page, i) => page.screenshot({ path: path.join(output, `failure-${i}.png`) })));
    console.error((error instanceof Error ? error.stack ?? error.message : String(error)).replace(/([?&](?:t|token)=)[^&\s"'<>]+/g, "$1[REDACTED]"));
    process.exitCode = 1;
} finally {
    await browser.close();
}
