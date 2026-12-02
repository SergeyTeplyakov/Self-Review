import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { startPreview } from "./serve.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = path.join(root, ".artifacts");
await mkdir(artifacts, { recursive: true });
const { server, url } = await startPreview();
let browser: Browser | undefined;
let checks = 0;
const errors: string[] = [];
const nonLocalRequests: string[] = [];

function check(condition: unknown, message: string): asserts condition {
  assert.ok(condition, message);
  checks++;
}
async function step(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: new RegExp(`^Step \\d+: ${name}$`) }).click();
}
async function content(page: Page, selector: string): Promise<string> {
  return await page.locator(selector).innerText();
}
async function noOverflow(page: Page): Promise<void> {
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "No page-level horizontal overflow");
  const clipped = await page.locator(".node").evaluateAll(nodes => nodes.some(node => node.scrollHeight > node.clientHeight + 1));
  check(!clipped, "Diagram node text fits without clipping");
}
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MR_BROWSER_CHANNEL ? { channel: process.env.MR_BROWSER_CHANNEL } : process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: "dark" });
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== new URL(url).origin) nonLocalRequests.push(request.url());
  });
  const response = await page.goto(url);
  check(response?.status() === 200, "Guide loads at a static-host subpath");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#play")?.disabled);
  check(await page.locator("#back").isDisabled(), "Back is disabled at the start");
  check((await content(page, "#step-count")).includes("1 / 8"), "Starts paused at the pinned request");
  check((await content(page, "#findings")).includes("Nothing has been reported"), "No premature sample results");

  await page.locator("#next").click();
  check((await content(page, "#step-title")).includes("One root"), "Next enters the root stage");
  await page.locator("#back").click();
  check((await content(page, "#step-count")).includes("1 / 8"), "Back returns to the initial stage");
  await step(page, "Parallel");
  check(await page.locator(".reviewer.active").count() === 3, "All three reviewers are active in parallel");
  check(await page.locator(".connection.active").count() === 3, "The fork has three active connections");
  await page.locator('[data-node="reviewer-c"]').focus();
  await page.keyboard.press("Enter");
  check((await content(page, "#inspector-title")).includes("Reviewer C"), "Keyboard activation inspects the selected node");
  check((await content(page, "#inspector-boundary")).includes("authorship and later support"), "Inspector explains proposals versus votes");

  await step(page, "Propose");
  check((await content(page, "#evidence-summary")).includes("5 initial proposals"), "Five original proposals are counted");
  check(await page.locator(".finding-state.accepted").count() === 0, "Initial reports publish nothing");
  check(await page.locator(".vote-decision").count() === 0, "Proposals are not shown as final votes");
  await step(page, "Discuss");
  check((await content(page, "#evidence-summary")).includes("4 consensus groups"), "Duplicates join into four groups");
  check(await page.locator(".connection.discussion[marker-start]").count() === 3, "Discussion links return to every original reviewer");
  await step(page, "Publish");
  check(await page.locator(".finding-state.accepted").count() === 3, "Three unanimous groups publish");
  check(await page.locator(".finding-state.dropped").count() === 1, "One disputed group remains unpublished");
  const retry = page.locator('[data-example="abort"]');
  check(!(await retry.locator(".proposal-line").innerText()).includes("C ·"), "C was not an original retry proposer");
  check((await retry.locator(".vote-list li").nth(2).innerText()).includes("agree"), "C nevertheless agrees in its final vote");
  check(await page.locator(".vote-decision.disagree").count() === 1 && await page.locator(".vote-decision.uncertain").count() === 1, "Disagreement and uncertainty are distinct");
  await page.locator('[data-example="guard"] summary').click();
  check((await content(page, '[data-example="guard"] details')).includes("already rejects null"), "Unpublished vote rationale remains inspectable");
  await noOverflow(page);

  await step(page, "Decide");
  check((await retry.locator(".decision").innerText()).includes("Held for your approval"), "Default policy does not authorize fixing");
  await page.locator("#policy").selectOption("fix");
  check((await retry.locator(".decision").innerText()).includes("delivery queue"), "Fix-clear policy explains normal delivery");
  await page.locator("#policy").selectOption("required");
  check((await retry.locator(".decision").innerText()).includes("delivery queue"), "Required merge priority qualifies for required-only delivery");
  check((await content(page, '[data-example="note"] .decision')).includes("FYI is not approvable"), "FYI remains ineligible for a fix");
  check((await content(page, '[data-example="expiry"] .decision')).includes("owning conversation"), "Ask questions return through the owner");
  await page.locator("#policy").selectOption("read-only");
  check(await page.locator(".decision").count() === 3, "Only published findings show policy outcomes");
  check((await retry.locator(".decision").innerText()).includes("No child triage"), "Read-only skips triage and delivery");
  await step(page, "Rate");
  check((await retry.locator(".rating-result").innerText()).includes("Unrated"), "Read-only has no inferred child assessment");
  await page.locator("#policy").selectOption("ask");
  check((await retry.locator(".rating-result").innerText()).includes("Useful · child assessment"), "Fix triage seeds usefulness");
  await retry.getByRole("button", { name: "Not useful", exact: true }).click();
  check((await retry.locator(".rating-result").innerText()).includes("Not useful · your vote"), "Explicit user vote overrides child assessment");
  check((await retry.locator(".decision").innerText()).includes("Held for your approval"), "Usefulness does not authorize a fix");
  check(await retry.locator(".vote-decision").count() === 3, "Usefulness does not rewrite reviewer votes");
  check(await retry.getByRole("button", { name: "Not useful", exact: true }).evaluate(node => node === document.activeElement), "Rating update preserves keyboard focus");
  await retry.getByRole("button", { name: "Clear my vote" }).click();
  check((await retry.locator(".rating-result").innerText()).includes("child assessment"), "Clearing restores the child assessment");
  check(await page.locator('[data-example="guard"] .rating').count() === 0, "Unpublished hypotheses are not rated as findings");
  await page.locator('[data-node="consensus"]').click();
  await page.screenshot({ path: path.join(artifacts, "preview-dark.png"), fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: path.join(artifacts, "preview-light.png"), fullPage: true });

  await page.locator("#scenario").selectOption("stop");
  await step(page, "Stop");
  check(await content(page, "#run-status") === "Stopping", "Stop request does not claim immediate termination");
  await page.locator("#next").click();
  check(await content(page, "#run-status") === "Stopping", "Unverified shutdown remains Stopping");
  check((await content(page, "#stage-note")).includes("Missing logs"), "Shutdown evidence blocker is explained");
  await page.locator("#next").click();
  check(await content(page, "#run-status") === "Stopped", "Verified simulated cleanup completes stop");
  check(await page.locator(".finding-state.accepted").count() === 0, "Stopped path publishes no findings");
  check(await page.locator(".finding").count() === 4, "Already saved candidates survive stopping");

  await page.locator("#scenario").selectOption("error");
  await step(page, "Partial");
  check(await content(page, "#run-status") === "Partial run", "Partial completion distinguishes failed coverage");
  check(await page.locator(".reviewer.problem").count() === 1, "Failed reviewer is explicitly marked");
  check(await page.locator(".finding").count() === 3, "Successful reports remain available");
  check(await page.locator(".finding-state.accepted").count() === 0, "Error never creates invented consensus");

  await page.locator("#scenario").selectOption("happy");
  await page.clock.install();
  await page.locator("#play").click();
  await page.clock.fastForward(5300);
  check((await content(page, "#step-count")).includes("2 / 8"), "Play advances automatically");
  await page.locator("#play").click();
  await page.clock.fastForward(11000);
  check((await content(page, "#step-count")).includes("2 / 8"), "Pause freezes playback");
  await page.locator("#restart").click();
  check((await content(page, "#step-count")).includes("1 / 8"), "Restart rewinds without autoplay");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await step(page, "Parallel");
  await page.locator("#play").click();
  check(await page.locator(".connection.active").first().evaluate(node => getComputedStyle(node).animationName) === "none", "Reduced motion disables flow animation during playback");
  await page.locator("#play").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await page.screenshot({ path: path.join(artifacts, "preview-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 320, height: 740 });
  await noOverflow(page);

  const plain = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  await plain.goto(url);
  check(await plain.locator(".reading li").count() === 6, "Full process is readable without JavaScript");
  check(await plain.locator("#play").isDisabled(), "Unusable controls stay disabled without JavaScript");
  check(await plain.locator("noscript").isVisible(), "No-JavaScript fallback is explained");
  await plain.close();

  check(errors.length === 0, `No browser errors: ${errors.join("; ")}`);
  check(nonLocalRequests.length === 0, "No external requests or telemetry");
  console.log(`PASS: ${checks} browser assertions. Screenshots: ${artifacts}`);
} finally {
  await browser?.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
