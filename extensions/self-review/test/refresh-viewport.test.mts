import { test } from "node:test";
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

// Records where the anchor line sits in the main pane after every DOM change and every painted frame.
async function watchAnchor(page: Page) {
    await page.evaluate((anchor) => {
        const main = document.querySelector<HTMLElement>("#main");
        if (!main) throw new Error("Main content pane is missing.");
        const samples: Array<{ kind: string; offset: number | null; at: number }> = [];
        let renders = 0;
        const measure = (kind: string) => {
            const cell = [...main.querySelectorAll("tr.row td.code")].find((td) => td.textContent === anchor);
            const offset = cell ? cell.getBoundingClientRect().top - main.getBoundingClientRect().top : null;
            samples.push({ kind, offset, at: performance.now() });
        };
        new MutationObserver(() => measure("mutation")).observe(main, { childList: true, subtree: true, characterData: true });
        new MutationObserver(() => renders++).observe(main, { childList: true });
        const frame = () => {
            measure("frame");
            requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        Object.assign(window, { anchorSamples: samples, anchorRenders: () => renders });
    }, ANCHOR);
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
        document.getSelection()?.setBaseAndExtent(...point(from), ...point(from + part.length));
        return document.getSelection()?.toString();
    }, { anchor: ANCHOR, part });
}

async function settle(f: Awaited<ReturnType<typeof fixture>>, page: Page, anchor: Awaited<ReturnType<typeof watchAnchor>>) {
    const deadline = Date.now() + 60_000;
    let idle = false;
    let quiet = 0;
    while (Date.now() < deadline) {
        await delay(250);
        idle = f.service.refreshState(f.reviewId).status === "idle";
        quiet = await page.evaluate(() => {
            const samples = (window as unknown as { anchorSamples: Sample[] }).anchorSamples;
            const last = samples.filter((s) => s.kind === "mutation").at(-1);
            return performance.now() - (last?.at ?? 0);
        });
        if (idle && quiet > 2000) return;
    }
    throw new Error(`The review did not settle: refresh ${idle ? "idle" : "running"}, ${Math.round(quiet)} ms since the last change, ${await anchor.renders()} renders.`);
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
        await step();
        await f.service.refresh(f.reviewId);
        await delay(300);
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
    phase = "done";
});
