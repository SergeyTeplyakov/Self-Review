import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Delivery, ReviewService, SettingsService, Store, runGit, startReviewServer } from "./modules.mjs";

// End-to-end coverage of docs/learned-rule-destinations.md: real git repository, settings store, review
// service and HTTP server, driven through the same endpoints the canvas uses.

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "web");
const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args]);

const ANALYZERS = "src/ErrorProne.NET.CoreAnalyzers";
const SOURCES = {
    check: `${ANALYZERS}/Rules/Check.cs`,
    facts: `${ANALYZERS}/Facts.cs`,
    sibling: "src/ErrorProne.NET.CoreAnalyzers.Tests/CheckTests.cs",
    helper: "src/ErrorProne.NET.Core/Helper.cs",
    script: "web/app.ts",
    guide: "docs/guide.md",
};
const DOCUMENTATION = ".github/instructions/csharp-documentation.instructions.md";
const DOCUMENTATION_TEXT = `---\napplyTo: "**/*.cs"\n---\n\n# Documentation\n`;
const CSHARP = ".github/instructions/csharp.instructions.md";
const GENERAL = ".github/copilot-instructions.md";
const CSHARP_DESTINATION = { kind: "language", language: "csharp", applyTo: "**/*.cs" };
const mapping = (pathPrefix: string, instructionRoot: string, splitLanguageSpecific: boolean) => ({ pathPrefix, instructionRoot, splitLanguageSpecific });
const sorted = (...files: string[]) => [...files].sort();

interface Json {
    status?: string;
    savedTo?: string | null;
    saveError?: string;
    needsConfirmation?: boolean;
    instructionMappings?: unknown[];
    settings?: { instructionMappings: unknown[] };
    error?: { code: string; message: string };
}

function required<T>(value: T | null | undefined): T {
    assert.ok(value);
    return value;
}

async function createFixture(t: TestContext, manual = false) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "sr-rule-routing-"));
    t.after(() => rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    const repo = path.join(tmp, "ErrorProne.NET");
    await runGit(tmp, ["init", "-q", "-b", "main", repo]);
    const write = async (relative: string, contents: string) => {
        const file = path.join(repo, ...relative.split("/"));
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, contents);
    };
    for (const source of Object.values(SOURCES)) await write(source, "// base\n");
    await write(DOCUMENTATION, DOCUMENTATION_TEXT);
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "base");
    await git(repo, "checkout", "-q", "-b", "feature");
    for (const source of Object.values(SOURCES)) await write(source, "// base\n// changed\n");

    const store = new Store(path.join(tmp, "data"));
    const settings = new SettingsService({ store });
    if (manual) await settings.update(repo, { autoSaveLearnedRules: false });
    const service = new ReviewService({
        store, settings, autoSaveLearnedRules: root => settings.autoSaveForWrite(root),
    });
    const reviewId = await service.ensureReview({ repoPath: repo, base: "main" });
    const delivery = new Delivery({ service, send: async () => "sm-1", reviewIds: () => [reviewId] });

    const read = (relative: string) => readFile(path.join(repo, ...relative.split("/")), "utf8");
    const instructionFiles = async () => (await readdir(repo, { recursive: true }))
        .map((entry) => entry.replace(/\\/g, "/"))
        .filter((entry) => /(^|\/)\.github\/.+\.md$/.test(entry))
        .sort();
    const lesson = async (lessonId: string) => required((await service.getReview(reviewId)).lessons.find((item) => item.lessonId === lessonId));
    const propose = async (reviewedFile: string, rule: string, extra: { destination?: { kind: "general" } } = {}) => {
        const { thread, message } = await service.createThread(reviewId, { kind: "file", path: reviewedFile, body: `/learn ${rule}`, author: "user" });
        const reply = await service.addMessage(reviewId, thread.threadId, {
            author: "agent", inReplyTo: message.messageId, body: rule, lessons: [{ rule, scope: "repo", ...extra }],
        });
        return required(reply.message.lessonIds?.[0]);
    };

    async function withApi<T>(fn: (api: {
        get: (pathName: string) => Promise<{ status: number; json: Json }>;
        post: (pathName: string, body: unknown) => Promise<{ status: number; json: Json }>;
        preview: (lessonId: string, body?: unknown) => Promise<{ status: number; json: Json }>;
        save: (lessonId: string, body: Record<string, unknown>) => Promise<{ status: number; json: Json }>;
        settingsMappings: () => Promise<unknown[]>;
    }) => Promise<T>): Promise<T> {
        const server = await startReviewServer({ instanceId: "rule-routing", getReviewId: () => reviewId, service, delivery, settings, webRoot: WEB_ROOT });
        try {
            const url = new URL(server.url);
            const token = required(url.searchParams.get("t"));
            const headers = { "X-MR-Token": token, "X-MR-Review": reviewId, "Content-Type": "application/json" };
            const call = async (method: string, pathName: string, body?: unknown) => {
                const response = await fetch(new URL(`/api/${pathName}`, url), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
                return { status: response.status, json: await response.json() as Json };
            };
            const post = (pathName: string, body: unknown) => call("POST", pathName, body);
            return await fn({
                get: (pathName) => call("GET", pathName),
                post,
                preview: (lessonId, body = {}) => post(`lessons/${lessonId}/destination`, body),
                save: (lessonId, body) => post(`lessons/${lessonId}/save`, { scope: "repo", ...body }),
                settingsMappings: async () => required((await call("GET", "state")).json.settings).instructionMappings,
            });
        } finally {
            await server.close();
        }
    }

    return { repo, store, settings, service, reviewId, read, write, instructionFiles, lesson, propose, withApi };
}

test("an unreadable auto-save setting explains a proposal, an explicit opt-out does not", async t => {
    const f = await createFixture(t, true);
    const off = await f.lesson(await f.propose(SOURCES.script, "Keep types explicit."));
    assert.equal(off.status, "proposed");
    assert.equal(off.saveError, undefined);
    await writeFile(f.store.settingsFile(), "{ not json");
    const failed = await f.lesson(await f.propose(SOURCES.script, "Keep names short."));
    assert.equal(failed.status, "proposed");
    assert.match(required(failed.saveError), /could not read auto-save settings: .*invalid JSON/i);
    assert.deepEqual(await f.instructionFiles(), [DOCUMENTATION]);
});

test("first /learn saves at the closest root, offers one move and remembers the confirmed mapping", async t => {
    const f = await createFixture(t);
    const source = `${ANALYZERS}/${GENERAL}`;
    await f.write(GENERAL, "# Root\n");
    await f.write(source, "# Local\r\n");
    const rule = "Validate options before use.";
    const id = await f.propose(SOURCES.check, rule);
    const saved = await f.lesson(id);
    assert.deepEqual([saved.status, saved.savedTo], ["saved", source]);
    assert.deepEqual(saved.inferredMapping, { pathPrefix: ANALYZERS, instructionRoot: ANALYZERS });
    assert.equal(await f.read(source), `# Local\r\n\r\n- ${rule}\r\n`);
    assert.equal(await f.read(GENERAL), "# Root\n");
    const another = await f.lesson(await f.propose(SOURCES.facts, "Check the input."));
    assert.equal(another.inferredMapping, undefined);
    const choice = mapping(ANALYZERS, "", true);
    await f.withApi(async api => {
        const preview = await api.preview(id, { mapping: choice });
        assert.equal(preview.json.savedTo, CSHARP);
        const move = { rule, mapping: choice, expectedInstructionMappings: [], expectedSavedTo: CSHARP, moveFrom: source };
        assert.equal((await api.save(id, { ...move, moveFrom: GENERAL })).status, 409);
        assert.equal((await api.save(id, move)).json.savedTo, CSHARP);
        assert.deepEqual(await api.settingsMappings(), [choice]);
    });
    assert.equal(await f.read(source), "# Local\r\n\r\n- Check the input.\r\n");
    assert.equal(await f.read(CSHARP), `---\napplyTo: "**/*.cs"\n---\n\n- ${rule}\n`);
    const next = await f.lesson(await f.propose(SOURCES.facts, "Validate results."));
    assert.equal(next.savedTo, CSHARP);
    assert.equal(next.inferredMapping, undefined);
});

test("inference protects existing guidelines and refuses to remove edited text", async t => {
    const f = await createFixture(t);
    await f.write(GENERAL, "- Existing rule.\n");
    const existing = await f.lesson(await f.propose(SOURCES.script, "Existing rule."));
    assert.equal(existing.inferredMapping, undefined);
    const rule = "Keep types explicit.";
    const id = await f.propose(SOURCES.script, rule);
    const edited = "- Existing rule.\n- Keep types explicit where useful.\n";
    await f.write(GENERAL, edited);
    await f.withApi(async api => {
        const result = await api.save(id, { rule, moveFrom: GENERAL, expectedSavedTo: `web/${GENERAL}`,
            mapping: mapping("web", "web", false), expectedInstructionMappings: [] });
        assert.equal(result.status, 409);
        assert.deepEqual(await api.settingsMappings(), []);
    });
    assert.equal(await f.read(GENERAL), edited);
    assert.deepEqual(await f.instructionFiles(), sorted(GENERAL, DOCUMENTATION));
});

test("confirming the inferred file verifies a unique bullet without restoring old wording", async t => {
    const f = await createFixture(t);
    const rule = "Keep types explicit.";
    const id = await f.propose(SOURCES.script, rule);
    const original = await f.read(GENERAL);
    const choice = mapping("web", "", false);
    const confirm = { rule, moveFrom: GENERAL, expectedSavedTo: GENERAL, mapping: choice, expectedInstructionMappings: [] };
    await f.withApi(async api => {
        for (const text of ["- Revised wording.\n", "", original + original]) {
            await f.write(GENERAL, text);
            assert.equal((await api.save(id, confirm)).status, 409);
            assert.equal(await f.read(GENERAL), text);
            assert.deepEqual(await api.settingsMappings(), []);
        }
        await f.write(GENERAL, original);
        assert.equal((await api.save(id, confirm)).status, 200);
        assert.equal(await f.read(GENERAL), original);
        assert.deepEqual(await api.settingsMappings(), [choice]);
    });
});

test("a shared bullet can be confirmed in place but not removed by one thread", async t => {
    const f = await createFixture(t);
    const rule = "Document each change.";
    const id = await f.propose(SOURCES.script, rule);
    const other = await f.propose(SOURCES.guide, rule);
    assert.equal((await f.lesson(other)).savedTo, GENERAL);
    await f.withApi(async api => {
        const confirm = { rule, moveFrom: GENERAL, expectedInstructionMappings: [] };
        const result = await api.save(id, { ...confirm, expectedSavedTo: `web/${GENERAL}`, mapping: mapping("web", "web", false) });
        assert.equal(result.status, 409);
        assert.match(required(result.json.error).message, /another saved guideline/i);
        assert.deepEqual(await api.settingsMappings(), []);
        assert.deepEqual(await f.instructionFiles(), sorted(GENERAL, DOCUMENTATION));
        assert.equal((await api.save(id, { ...confirm, expectedSavedTo: GENERAL, mapping: mapping("web", "", false) })).status, 200);
    });
    assert.equal(await f.read(GENERAL), `- ${rule}\n`);
});

test("a saved guideline in another review of this checkout also protects a shared bullet", async t => {
    const f = await createFixture(t);
    const rule = "Document each change.";
    const id = await f.propose(SOURCES.script, rule);
    const pending = await f.service.ensureReview({ repoPath: f.repo, scope: "pending" });
    const { thread, message } = await f.service.createThread(pending, { kind: "file", path: SOURCES.guide, body: `/learn ${rule}`, author: "user" });
    await f.service.addMessage(pending, thread.threadId, {
        author: "agent", inReplyTo: message.messageId, body: rule, lessons: [{ rule, scope: "repo" }],
    });
    await assert.rejects(f.service.saveLesson(f.reviewId, id, {
        scope: "repo", rule, moveFrom: GENERAL, expectedSavedTo: `web/${GENERAL}`,
        mapping: mapping("web", "web", false), expectedInstructionMappings: [],
    }), /another saved guideline/i);
    assert.equal(await f.read(GENERAL), `- ${rule}\n`);
});

for (const failure of ["settingsFile", "reviewFile"] as const) {
    test(`a move interrupted at ${failure} can finish without rewriting either instruction file`, async t => {
        const f = await createFixture(t);
        const rule = "Keep types explicit.";
        const id = await f.propose(SOURCES.script, rule);
        const target = `web/${GENERAL}`;
        const choice = mapping("web", "web", false);
        const move = { rule, moveFrom: GENERAL, expectedSavedTo: target, mapping: choice, expectedInstructionMappings: [] };
        await f.withApi(async api => {
            const metadata = failure === "settingsFile" ? f.store.settingsFile() : f.store.reviewFile(f.reviewId);
            const fault = t.mock.method(f.store, failure, () => existsSync(path.join(f.repo, target)) ? f.store.root : metadata);
            assert.equal((await api.save(id, move)).status, 500);
            fault.mock.restore();
            assert.equal((await f.lesson(id)).savedTo, GENERAL);
            assert.equal(await f.read(GENERAL), "");
            const saved = await f.read(target);
            assert.equal(saved, `- ${rule}\n`);
            await f.write(target, "- Edited.\n");
            assert.equal((await api.save(id, move)).status, 409);
            assert.equal(await f.read(target), "- Edited.\n");
            await f.write(target, saved);
            assert.equal((await api.save(id, move)).json.savedTo, target);
            assert.deepEqual(await api.settingsMappings(), [choice]);
            assert.equal((await f.lesson(id)).savedTo, target);
            assert.equal(await f.read(target), saved);
            assert.equal(await f.read(GENERAL), "");
        });
    });
}

test("manual first use confirms the mapping, creates the exact language file beside existing documentation rules, and survives a provider restart", async (t) => {
    const f = await createFixture(t, true);
    const analyzers = mapping(ANALYZERS, "", true);
    await f.withApi(async (api) => {
        assert.deepEqual(await api.settingsMappings(), []);
        const first = "Document every public analyzer.";
        const firstId = await f.propose(SOURCES.check, first);
        const proposed = await f.lesson(firstId);
        assert.deepEqual([proposed.reviewedPath, proposed.destination], [SOURCES.check, CSHARP_DESTINATION]);

        const unmapped = await api.save(firstId, { rule: first });
        assert.deepEqual([unmapped.status, unmapped.json.status], [200, "proposed"]);
        assert.match(unmapped.json.saveError ?? "", /Choose an instruction destination/);
        assert.deepEqual(await f.instructionFiles(), [DOCUMENTATION], "no instruction file is written without a mapping");

        const preview = await api.preview(firstId, { mapping: analyzers, destination: CSHARP_DESTINATION });
        assert.deepEqual(preview.json, { savedTo: CSHARP, needsConfirmation: true });
        assert.deepEqual(await api.settingsMappings(), [], "a preview does not persist the mapping");
        assert.deepEqual(await f.instructionFiles(), [DOCUMENTATION]);

        const saved = await api.save(firstId, { rule: first, mapping: analyzers, destination: CSHARP_DESTINATION, expectedSavedTo: CSHARP });
        assert.deepEqual([saved.status, saved.json.status, saved.json.savedTo], [200, "saved", CSHARP]);
        assert.equal(await f.read(CSHARP), `---\napplyTo: "**/*.cs"\n---\n\n- ${first}\n`);
        assert.equal(await f.read(DOCUMENTATION), DOCUMENTATION_TEXT, "the topical documentation file is never reused");
        assert.deepEqual(await api.settingsMappings(), [analyzers]);

        const second = "Name analyzer diagnostics consistently.";
        const secondId = await f.propose(SOURCES.facts, second);
        assert.deepEqual((await api.preview(secondId)).json, { savedTo: CSHARP, needsConfirmation: false });
        assert.equal((await api.save(secondId, { rule: second, expectedSavedTo: CSHARP })).json.status, "saved");
        assert.equal((await api.save(secondId, { rule: second })).json.status, "saved", "saving again is idempotent");
        assert.equal(await f.read(CSHARP), `---\napplyTo: "**/*.cs"\n---\n\n- ${first}\n\n- ${second}\n`);
        assert.deepEqual(await f.instructionFiles(), sorted(CSHARP, DOCUMENTATION));
    });

    const reopenedStore = new Store(f.store.root);
    const reopened = new ReviewService({ store: reopenedStore, settings: new SettingsService({ store: reopenedStore }) });
    assert.deepEqual((await reopened.getReview(f.reviewId)).lessons.map((item) => [item.status, item.savedTo]), [["saved", CSHARP], ["saved", CSHARP]]);
    assert.deepEqual((await new SettingsService({ store: reopenedStore }).get(f.repo)).instructionMappings, [analyzers]);
});

test("manual saving selects the longest whole path prefix and holds unmapped files", async (t) => {
    const f = await createFixture(t, true);
    const mappings = [mapping(ANALYZERS, "", true), mapping(`${ANALYZERS}/Rules`, ANALYZERS, true)];
    await f.withApi(async (api) => {
        assert.deepEqual((await api.post("settings", { instructionMappings: mappings })).json.instructionMappings, mappings);

        for (const [reviewedFile, savedTo] of [
            [SOURCES.check, `${ANALYZERS}/${CSHARP}`],
            [SOURCES.facts, CSHARP],
        ]) {
            const rule = `Keep ${path.posix.basename(reviewedFile)} analyzers focused.`;
            const lessonId = await f.propose(reviewedFile, rule);
            assert.deepEqual((await api.preview(lessonId)).json, { savedTo, needsConfirmation: true });
            const saved = await api.save(lessonId, { rule, expectedSavedTo: savedTo });
            assert.deepEqual([saved.json.status, saved.json.savedTo], ["saved", savedTo]);
        }

        // "CoreAnalyzers.Tests" shares a string prefix with "CoreAnalyzers" but is not inside it.
        for (const reviewedFile of [SOURCES.sibling, SOURCES.helper]) {
            const rule = `Keep ${path.posix.basename(reviewedFile)} deterministic.`;
            const lessonId = await f.propose(reviewedFile, rule);
            const preview = await api.preview(lessonId);
            assert.equal(preview.status, 400);
            assert.match(preview.json.error?.message ?? "", /Choose an instruction destination/);
            const save = await api.save(lessonId, { rule });
            assert.deepEqual([save.status, save.json.status], [200, "proposed"]);
            assert.match(save.json.saveError ?? "", /Choose an instruction destination/);
        }
    });
    assert.deepEqual(await f.instructionFiles(), sorted(`${ANALYZERS}/${CSHARP}`, CSHARP, DOCUMENTATION));
    assert.equal(await f.read(DOCUMENTATION), DOCUMENTATION_TEXT);
});

test("the split setting chooses between the exact language file and an applicable scoped file, and repository-wide rules always use the general file", async (t) => {
    const f = await createFixture(t, true);
    const core = "src/ErrorProne.NET.Core";
    await f.withApi(async (api) => {
        await api.post("settings", { instructionMappings: [mapping(core, "", false)] });

        const unsplit = "Prefer expression-bodied members.";
        const unsplitId = await f.propose(SOURCES.helper, unsplit);
        assert.deepEqual((await api.preview(unsplitId)).json, { savedTo: DOCUMENTATION, needsConfirmation: false });
        assert.equal((await api.save(unsplitId, { rule: unsplit, expectedSavedTo: DOCUMENTATION })).json.savedTo, DOCUMENTATION);
        assert.equal(await f.read(DOCUMENTATION), `${DOCUMENTATION_TEXT}\n- ${unsplit}\n`);

        const wide = "Keep public APIs small.";
        const wideId = await f.propose(SOURCES.helper, wide, { destination: { kind: "general" } });
        assert.deepEqual((await api.preview(wideId)).json, { savedTo: GENERAL, needsConfirmation: false });
        assert.equal((await api.save(wideId, { rule: wide })).json.savedTo, GENERAL);
        assert.deepEqual(await f.instructionFiles(), sorted(DOCUMENTATION, GENERAL));

        await api.post("settings", { instructionMappings: [mapping(core, "", true)] });
        const split = "Avoid static mutable state.";
        const splitId = await f.propose(SOURCES.helper, split);
        assert.deepEqual((await api.preview(splitId)).json, { savedTo: CSHARP, needsConfirmation: true });
        assert.equal((await api.save(splitId, { rule: split, expectedSavedTo: CSHARP })).json.savedTo, CSHARP);
        assert.equal(await f.read(CSHARP), `---\napplyTo: "**/*.cs"\n---\n\n- ${split}\n`);
        assert.equal(await f.read(DOCUMENTATION), `${DOCUMENTATION_TEXT}\n- ${unsplit}\n`, "the scoped documentation file is untouched once splitting is on");

        const wideAgain = "Prefer small public surfaces.";
        const wideAgainId = await f.propose(SOURCES.helper, wideAgain, { destination: { kind: "general" } });
        assert.equal((await api.save(wideAgainId, { rule: wideAgain })).json.savedTo, GENERAL);
        assert.equal(await f.read(GENERAL), `- ${wide}\n\n- ${wideAgain}\n`);
    });
});

test("auto-save respects a configured split even when the scoped file is new", async (t) => {
    const f = await createFixture(t);
    await f.write(CSHARP, `---\napplyTo: "**/*.cs"\n---\n\n# C#\n`);
    await f.withApi(async (api) => {
        await api.post("settings", { autoSaveLearnedRules: true, instructionMappings: [mapping("", "", true)] });

        const applicable = "Check cancellation tokens.";
        const applicableId = await f.propose(SOURCES.check, applicable);
        const autoSaved = await f.lesson(applicableId);
        assert.deepEqual([autoSaved.status, autoSaved.savedTo], ["saved", CSHARP]);
        assert.equal(await f.read(CSHARP), `---\napplyTo: "**/*.cs"\n---\n\n# C#\n\n- ${applicable}\n`);

        const wide = "Explain every public setting in the guide.";
        const wideId = await f.propose(SOURCES.guide, wide);
        assert.deepEqual([(await f.lesson(wideId)).status, (await f.lesson(wideId)).savedTo], ["saved", GENERAL]);
        assert.equal(await f.read(GENERAL), `- ${wide}\n`);

        const held = "Prefer const assertions.";
        const heldId = await f.propose(SOURCES.script, held);
        const proposal = await f.lesson(heldId);
        const scoped = ".github/instructions/typescript.instructions.md";
        assert.deepEqual([proposal.status, proposal.savedTo], ["saved", scoped]);
        assert.deepEqual(await f.instructionFiles(), sorted(CSHARP, DOCUMENTATION, GENERAL, scoped));
        assert.equal(await f.read(scoped), `---\napplyTo: "**/*.ts"\n---\n\n- ${held}\n`);
    });
});
