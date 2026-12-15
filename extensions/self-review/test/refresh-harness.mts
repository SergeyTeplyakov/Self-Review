import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { Delivery, ReviewService, Store, runGit, startReviewServer } from "./modules.mjs";
import { writeWorktreeFile } from "./worktree-write.mjs";

const LINE_COUNT = 400;
export const FILE = "src/long.ts";
export const ANCHOR = "export const line250 = 250;";
export const ANCHOR_OFFSET = 200;

export const lines = (edit: (lines: string[]) => void = () => {}) => {
    const result = Array.from({ length: LINE_COUNT }, (_, i) => `export const line${i + 1} = ${i + 1};`);
    edit(result);
    return `${result.join("\n")}\n`;
};

export async function launch(): Promise<Browser | null> {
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

// `shared` edits the long file in place on both branches, so it adds no change to the diff and keeps every line number.
export async function fixture(shared: (lines: string[]) => void = () => {}) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "refresh-viewport-"));
    const repo = path.join(tmp, "repo");
    await mkdir(path.join(repo, "src"), { recursive: true });
    const git = (...args: string[]) => runGit(repo, ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
        "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args]);
    const put = (file: string, text: string) => writeWorktreeFile(path.join(repo, ...file.split("/")), text);
    await git("init", "-q", "-b", "main");
    await put(FILE, lines(shared));
    await git("add", ".");
    await git("commit", "-qm", "base");
    await git("checkout", "-qb", "feature");
    await put(FILE, lines((l) => {
        shared(l);
        l[19] = "export const line20 = 2000;";
        l[379] = "export const line380 = 38000;";
    }));
    await git("commit", "-qam", "feature");
    const service = new ReviewService({ store: new Store(path.join(tmp, "data")) });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main", scope: "all" });
    const commitFile = async (message: string) => {
        await git("add", "--", FILE);
        await git("commit", "-qm", message, "--", FILE);
    };
    return { tmp, repo, put, service, reviewId, commitFile };
}

export type Fixture = Awaited<ReturnType<typeof fixture>>;

export async function startServer(f: Awaited<ReturnType<typeof fixture>>, instanceId: string) {
    return startReviewServer({
        instanceId, getReviewId: () => f.reviewId, service: f.service,
        delivery: new Delivery({ service: f.service, send: async () => { throw new Error("Unexpected delivery"); } }),
        webRoot: fileURLToPath(new URL("../dist/web/", import.meta.url)),
        findPullRequest: async () => null,
    });
}

type Sample = { kind: string; offset: number | null; at: number };

// Measure against the pane's initial top, so a changed header cannot hide screen-relative movement.
// The "focused-editor" target follows whichever comment editor has keyboard focus, so a replaced editor is still measured.
export async function watchAnchor(page: Page, target?: { selector: string; offset: number } | "focused-editor") {
    await page.evaluate(({ anchor, target }) => {
        const main = document.querySelector<HTMLElement>("#main");
        if (!main) throw new Error("Main content pane is missing.");
        const paneTop = main.getBoundingClientRect().top;
        const samples: Array<{ kind: string; offset: number | null; at: number }> = [];
        let renders = 0;
        const focusedEditor = () => {
            const el = document.activeElement;
            return el instanceof HTMLTextAreaElement && el.dataset.composer && main.contains(el) ? el : null;
        };
        const locate = () => target === "focused-editor" ? focusedEditor()
            : target ? main.querySelector(target.selector)
            : [...main.querySelectorAll("tr.row td.code")].find((td) => td.textContent === anchor);
        // Position and observe one live DOM; a remote locator can be detached by a queued refresh before evaluation.
        if (target && target !== "focused-editor") {
            const cell = locate();
            if (!cell) throw new Error("Discussion anchor is missing.");
            main.scrollTop += cell.getBoundingClientRect().top - paneTop - target.offset;
            const actual = cell.getBoundingClientRect().top - paneTop;
            if (Math.abs(actual - target.offset) > 1) throw new Error(`Discussion anchor starts at ${actual}, expected ${target.offset}.`);
        }
        const measure = (kind: string) => {
            const cell = locate();
            const offset = cell ? cell.getBoundingClientRect().top - paneTop : null;
            samples.push({ kind, offset, at: performance.now() });
        };
        measure("initial");
        new MutationObserver(() => measure("mutation")).observe(main, { childList: true, subtree: true, characterData: true });
        new MutationObserver(() => renders++).observe(main, { childList: true });
        const frame = () => {
            measure("frame");
            requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        Object.assign(window, { anchorSamples: samples, anchorRenders: () => renders });
    }, { anchor: ANCHOR, target });
    return {
        samples: () => page.evaluate(() => (window as unknown as { anchorSamples: Sample[] }).anchorSamples.slice()),
        renders: () => page.evaluate(() => (window as unknown as { anchorRenders: () => number }).anchorRenders()),
    };
}

export async function openAnchor(page: Page, url: string) {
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

export const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function settle(f: Awaited<ReturnType<typeof fixture>>, page: Page, anchor: Awaited<ReturnType<typeof watchAnchor>>) {
    const started = Date.now();
    const deadline = started + 60_000;
    let idle = false;
    let quiet = 0;
    let published = false;
    while (Date.now() < deadline) {
        await delay(250);
        idle = f.service.refreshState(f.reviewId).status === "idle";
        const revision = (await f.service.getReview(f.reviewId)).currentRevisionId;
        const browser = await page.evaluate((revision) => {
            const samples = (window as unknown as { anchorSamples: Sample[] }).anchorSamples;
            const last = samples.filter((s) => s.kind === "mutation").at(-1);
            return {
                quiet: performance.now() - (last?.at ?? 0),
                published: document.querySelector('#top .pill[title^="Revision captured"]')?.textContent?.startsWith(`${revision} ·`) === true
                    && document.querySelector<HTMLElement>("#review-status")?.hidden === true,
            };
        }, revision);
        quiet = Math.min(browser.quiet, Date.now() - started);
        published = browser.published;
        if (idle && published && quiet > 2000) return;
    }
    throw new Error(`The review did not settle: refresh ${idle ? "idle" : "running"}, published ${published}, ${Math.round(quiet)} ms since the last change, ${await anchor.renders()} renders.`);
}
