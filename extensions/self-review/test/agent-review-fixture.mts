import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type TestContext } from "node:test";
import { AgentReview, FindingOutcome, ReviewService, ReviewSkills, SettingsService, Store, git, parseUnifiedDiff } from "./modules.mjs";
import type { SendOptions } from "../src/lib/delivery.mjs";
import type { Review } from "../src/lib/review-service.mjs";
import type { Snapshot } from "../src/lib/git.mjs";
import type { Log } from "../types/contracts.js";
import { scriptedHost, type ScriptedHostOptions } from "./host-session-fake.mjs";

export interface FixtureOptions extends Omit<ScriptedHostOptions, "id" | "log"> {
    isProcessAlive?: (pid: number) => boolean;
}

export async function fixture(t: TestContext, options: FixtureOptions = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), "mr-agent-review-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new Store(root);
    const snapshot: Snapshot = {
        base: null,
        files: parseUnifiedDiff("diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n-old\n+new\n"),
        branch: "feature", baseCommit: "base", headCommit: "head", upstream: null, fingerprint: "one", uncommittedFiles: [],
    };
    const service = new ReviewService({
        store, isProcessAlive: options.isProcessAlive,
        git: { ...git, captureSnapshot: async () => snapshot, readWorkingFile: async () => ["new", ""], readCommitFile: async () => ["old", ""] },
    });
    await store.updateReview("review", () => ({
        review: {
            schema: 1, reviewId: "review", title: "Test", repoRoot: root, scope: "pending", branch: "feature", base: "main",
            paths: [], exclude: [], includeUntracked: true, contextLines: 3, currentRevisionId: null,
            git: null, revisions: [], threads: [], lessons: [], createdAt: new Date().toISOString(),
        } satisfies Review,
    }));
    await service.refresh("review");
    const sent: SendOptions[] = [];
    const log: Parameters<Log>[] = [];
    const settings = new SettingsService({ store });
    const reviewSkills = new ReviewSkills({ store });
    const host = scriptedHost({
        ...options,
        id: () => options.owner ?? "session-a",
        send: async o => { sent.push(o); return options.send ? options.send(o) : `transport-${sent.length}`; },
        log: (...args) => { log.push(args); },
    });
    const agent = new AgentReview({ service, settings, reviewSkills, host });
    const findingOutcome = new FindingOutcome(service, () => host.id());
    return { root, store, service, snapshot, agent, findingOutcome, settings, reviewSkills, sent, log };
}
