import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { AgentReview, commentConcurrencyLimit, Delivery, FindingOutcome, ReviewService, SettingsService, Store, runGit } from "./modules.mjs";
import type { SendOptions } from "../src/lib/delivery.mjs";
import { scriptedHost } from "./host-session-fake.mjs";

async function fixture(t: TestContext, limit: number | null = 2) {
    const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "sr-parallel-test-")));
    const root = path.join(tmp, "repo");
    t.after(() => rm(tmp, { recursive: true, force: true }));
    await runGit(tmp, ["init", "-q", "-b", "main", root]);
    const write = (file: string, value: string) => writeFile(path.join(root, file), value);
    const read = (file: string) => readFile(path.join(root, file), "utf8");
    await Promise.all(["a.txt", "b.txt", "c.txt"].map(file => write(file, "committed")));
    await runGit(root, ["add", "."]);
    await runGit(root, ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base"]);
    await write("a.txt", "user uncommitted");
    await write("untracked.txt", "user untracked");
    const store = new Store(path.join(tmp, "store"));
    const settings = new SettingsService({ store });
    const service = new ReviewService({ store, settings, autoSaveLearnedRules: async root => (await settings.get(root)).autoSaveLearnedRules });
    if (limit !== null) await settings.update(root, { commentConcurrency: limit });
    const reviewId = await service.ensureReview({ repoPath: root, scope: "pending" });
    const sent: SendOptions[] = [];
    const delivery = new Delivery({
        service, commentConcurrency: async repoRoot => commentConcurrencyLimit(await settings.get(repoRoot)),
        autoSaveLearnedRules: async repoRoot => (await settings.get(repoRoot)).autoSaveLearnedRules,
        send: async options => {
            sent.push(options);
            return `send-${sent.length}`;
        },
    });
    t.after(async () => {
        for (const options of sent) await delivery.onUserMessage({ data: { content: options.prompt } });
        await delivery.onIdle();
    });
    const newThread = (body: string, hold = false) => service.createThread(reviewId, { kind: "overview", body, hold });
    const send = async ({ thread, message }: Awaited<ReturnType<typeof newThread>>) =>
        delivery.deliver(reviewId, thread.threadId, message.messageId, "parallel-test");
    const runId = () => dispatchId(sent.at(-1)?.prompt ?? "");
    return { delivery, sent, service, settings, reviewId, root, read, write, newThread, send, runId };
}

function dispatchId(prompt: string) {
    const marker = /^\[self-review parallel:([^\]]+)\]/.exec(prompt);
    assert.ok(marker);
    return marker[1];
}

const changed = { body: "Implemented and checked.", outcome: "changed", verification: "fixture check passed" };
const answered = { body: "Here is the explanation.", outcome: "answered" };
const proposed = { body: "Re-read a.txt, update its value, then read it back.", outcome: "proposed" };

test("parallel processing is the default per repository and an explicit serial choice persists", async t => {
    const f = await fixture(t, null);
    const other = path.join(path.dirname(f.root), "other");
    await runGit(path.dirname(other), ["clone", "--quiet", f.root, other]);
    const otherReview = await f.service.ensureReview({ repoPath: other, scope: "pending" });
    const dispatch = async (reviewId: string) => {
        const { thread, message } = await f.service.createThread(reviewId, { kind: "overview", body: "What is in a.txt?" });
        const result = await f.delivery.deliver(reviewId, thread.threadId, message.messageId, "parallel-test");
        assert.equal(result.delivered, true);
        return f.sent.at(-1)?.prompt ?? "";
    };
    const answerParallel = async () => {
        const run = f.runId();
        const { jobs } = await f.delivery.parallel.take(run);
        assert.equal(jobs.length, 1);
        await f.delivery.parallel.finish(run, jobs[0].jobId, answered);
        assert.equal((await f.delivery.parallel.take(run)).done, true);
    };

    assert.equal((await f.settings.get(f.root)).commentConcurrency, undefined, "a new repository has no saved limit");
    assert.match(await dispatch(f.reviewId), /^\[self-review parallel:/);
    await answerParallel();

    await f.settings.update(f.root, { commentConcurrency: 1 });
    assert.equal((await f.settings.get(f.root)).commentConcurrency, 1, "serial is saved, not treated as unset");
    assert.match(await dispatch(f.reviewId), /^\[self-review sr:/);
    assert.match(await dispatch(otherReview), /^\[self-review parallel:/, "a serial choice applies only to its repository");
    await answerParallel();
});

test("without a saved limit, up to four independent comments are analyzed together", async t => {
    const f = await fixture(t, null);
    for (let i = 0; i < 5; i++) await f.newThread(`Explain item ${i}.`, true);
    assert.equal((await f.delivery.submit(f.reviewId, "parallel-test")).submitted, 5);
    const run = f.runId();
    const first = await f.delivery.parallel.take(run);
    assert.equal(first.jobs.length, 4);
    await f.delivery.parallel.finish(run, first.jobs[0].jobId, answered);
    const next = await f.delivery.parallel.take(run);
    assert.equal(next.jobs.length, 1, "the fifth comment waits for a free slot");
    for (const job of [...first.jobs.slice(1), ...next.jobs]) await f.delivery.parallel.finish(run, job.jobId, answered);
    assert.equal((await f.delivery.parallel.take(run)).done, true);
});

test("parallel processing starts newly eligible work while earlier workers are still running", async t => {
    const f = await fixture(t);
    await f.settings.update(f.root, { autoSaveLearnedRules: true });
    const a = await f.newThread("Change a.txt", true);
    const addFollowUp = () => f.service.addMessage(f.reviewId, a.thread.threadId, { author: "user", body: "Also update it again", hold: true });
    const followup = await addFollowUp();
    const b = await f.newThread("Change b.txt", true);
    const c = await f.newThread("Explain c.txt", true);
    const result = await f.delivery.submit(f.reviewId, "parallel-test");
    assert.equal(result.submitted, 4);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].mode, "immediate");
    const run = f.runId();
    const take = () => f.delivery.parallel.take(run);
    const wave = await take();
    assert.equal(wave.jobs.length, 2, JSON.stringify((await f.service.findMessage(f.reviewId, a.message.messageId)).message.delivery));
    assert.match(wave.jobs[0].prompt, /Change a\.txt/);
    assert.doesNotMatch(wave.jobs[0].prompt, /Also update it again/);
    assert.match(wave.jobs[1].prompt, /Change b\.txt/);
    assert.deepEqual(await take(), { done: false, jobs: [] }, "full capacity waits for a worker result without rejecting the run");
    for (const entry of [a, b]) {
        assert.equal((await f.service.findMessage(f.reviewId, entry.message.messageId)).message.delivery?.state, "processing");
    }
    for (const entry of [followup, c]) {
        assert.equal((await f.service.findMessage(f.reviewId, entry.message.messageId)).message.delivery?.state, "queued");
    }
    for (const { prompt } of wave.jobs) {
        assert.ok(prompt.includes(JSON.stringify(f.root)));
        assert.doesNotMatch(prompt, /read.only/i);
        assert.match(prompt, /proposed/);
        assert.match(prompt, /Auto-save learned rules is on/);
        assert.doesNotMatch(prompt, /make the smallest complete change in the working tree/);
    }
    const [jobA, jobB] = wave.jobs;
    const finish = (id: string, report: { body: string; outcome: string; verification?: string }) => f.delivery.parallel.finish(run, id, report);
    assert.equal((await finish(jobA.jobId, proposed)).outcome, "proposed");
    assert.equal(await f.read("a.txt"), "user uncommitted");
    const nextWorker = await take();
    assert.equal(nextWorker.jobs.length, 1, "the free slot admits the next independent thread before job B finishes");
    assert.match(nextWorker.jobs[0].prompt, /Explain c\.txt/);
    const [jobC] = nextWorker.jobs;
    await finish(jobB.jobId, answered);
    assert.deepEqual(await take(), { done: false, jobs: [] }, "the edit waits for the admitted analysis to finish");
    await finish(jobC.jobId, answered);
    assert.equal((await take()).edit?.jobId, jobA.jobId);
    assert.deepEqual(await take(), { done: false, jobs: [] }, "an applying edit remains the sole writer");
    await f.write("a.txt", "modified a");
    assert.equal(await f.read("a.txt"), "modified a");
    assert.equal((await finish(jobA.jobId, changed)).outcome, "changed");
    assert.deepEqual(await finish(jobA.jobId, changed), { accepted: false }, "a duplicate result cannot reply twice");
    assert.equal((await runGit(f.root, ["diff", "--cached", "--name-only"])).stdout, "");
    assert.equal((await f.service.findMessage(f.reviewId, followup.message.messageId)).message.delivery?.state, "queued",
        "reply to one batch comment does not prematurely answer the rest of the thread");
    const second = await take();
    assert.equal(second.jobs.length, 1);
    assert.match(second.jobs[0].prompt, /Also update it again/);
    assert.match(second.jobs[0].prompt, /Implemented and checked/);
    assert.ok(second.jobs[0].prompt.includes(JSON.stringify(f.root)));
    await finish(second.jobs[0].jobId, answered);
    assert.deepEqual(await take(), { done: true, jobs: [] });
    const thread = (await f.service.findMessage(f.reviewId, a.message.messageId)).thread;
    assert.deepEqual(thread.messages.filter(msg => msg.author === "agent").map(msg => msg.inReplyTo),
        [a.message.messageId, followup.message.messageId]);
});

test("a newly submitted independent comment immediately wakes the active run and fills a free slot", async t => {
    const f = await fixture(t);
    const a = await f.newThread("Explain a.txt");
    await f.send(a);
    const run = f.runId();
    const first = await f.delivery.parallel.take(run);
    assert.equal(first.jobs.length, 1);

    const b = await f.newThread("Explain b.txt");
    await f.send(b);
    assert.equal(f.sent.length, 2);
    assert.equal(f.sent[1].mode, "immediate");
    assert.ok(f.sent[1].prompt.startsWith(`[self-review parallel:${run}]`));

    const second = await f.delivery.parallel.take(run);
    assert.equal(second.jobs.length, 1);
    assert.match(second.jobs[0].prompt, /Explain b\.txt/);
    await f.delivery.parallel.finish(run, first.jobs[0].jobId, answered);
    await f.delivery.parallel.finish(run, second.jobs[0].jobId, answered);
    assert.deepEqual(await f.delivery.parallel.take(run), { done: true, jobs: [] });
});

for (const scope of ["pending", "all"] as const) {
    test(`two providers cannot both apply overlapping comments in one checkout (pending and ${scope})`, async t => {
        await overlappingComments(t, scope);
    });
}

async function overlappingComments(t: TestContext, scope: "pending" | "all") {
    const f = await fixture(t, null);
    const other = new ReviewService({ store: new Store(f.service.store.root) });
    const reviewId = scope === "pending" ? f.reviewId : await other.ensureReview({ repoPath: f.root, base: "main", scope });
    let dispatch = "";
    const second = new Delivery({
        service: other, commentConcurrency: async () => commentConcurrencyLimit(await f.settings.get(f.root)),
        send: async options => { dispatch = options.prompt; return "second"; },
    });
    const a = await f.newThread("Append A to a.txt");
    const b = await other.createThread(reviewId, { kind: "overview", body: "Append B to a.txt" });
    await f.send(a);
    await second.deliver(reviewId, b.thread.threadId, b.message.messageId, "second");
    const run = f.runId();
    const otherRun = dispatchId(dispatch);
    const [firstJob] = (await f.delivery.parallel.take(run)).jobs;
    const [secondJob] = (await second.parallel.take(otherRun)).jobs;
    await f.delivery.parallel.finish(run, firstJob.jobId, proposed);
    await second.parallel.finish(otherRun, secondJob.jobId, proposed);
    // Pause A after it checked the previous writer, before it publishes "applying".
    // Let B either contend on the real lock or complete admission if the lock is missing.
    let pause!: () => void;
    let release!: () => void;
    let contend!: () => void;
    const paused = new Promise<void>(resolve => { pause = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const contention = new Promise<void>(resolve => { contend = resolve; });
    const update = f.service.store.updateReview.bind(f.service.store);
    t.mock.method(f.service.store, "updateReview", async (...args: Parameters<typeof update>) => {
        pause();
        await released;
        return update(...args);
    }, { times: 1 });
    const open = fs.promises.open;
    const spy = t.mock.method(fs.promises, "open", async (...args: Parameters<typeof open>) => {
        try {
            return await open(...args);
        } catch (error) {
            if (args[1] === "wx" && error instanceof Error && "code" in error && error.code === "EEXIST") contend();
            throw error;
        }
    });
    syncBuiltinESMExports();
    const firstTake = f.delivery.parallel.take(run);
    const secondTake = Promise.race([paused, firstTake]).then(() => second.parallel.take(otherRun));
    try {
        await Promise.race([contention, secondTake]);
    } finally {
        release();
        spy.mock.restore();
        syncBuiltinESMExports();
    }
    const [first, competing] = await Promise.all([firstTake, secondTake]);
    assert.equal([first, competing].filter(wave => wave.edit).length, 1);
    assert.equal(first.edit?.jobId, firstJob.jobId);
    const original = await f.read("a.txt");
    assert.deepEqual(competing, { done: true, jobs: [] }, "no competing write or phantom worker");
    const saved = await f.service.findMessage(reviewId, b.message.messageId);
    assert.equal(saved.message.body, "Append B to a.txt");
    assert.equal(saved.message.delivery?.state, "no-reply");
    assert.match(saved.message.delivery.error ?? "", /resend/i);
    await f.write("a.txt", original + " A");
    assert.equal((await f.delivery.parallel.finish(run, firstJob.jobId, changed)).outcome, "changed");
    assert.equal((await f.delivery.parallel.take(run)).done, true);

    await second.deliver(reviewId, b.thread.threadId, b.message.messageId, "second", { retry: true });
    const retry = dispatchId(dispatch);
    const [job] = (await second.parallel.take(retry)).jobs;
    await second.parallel.finish(retry, job.jobId, proposed);
    assert.equal((await second.parallel.take(retry)).edit?.jobId, job.jobId);
    await f.write("a.txt", (await f.read("a.txt")) + " B");
    assert.equal(await f.read("a.txt"), original + " A B");
    assert.equal((await second.parallel.finish(retry, job.jobId, changed)).outcome, "changed");
    assert.equal((await second.parallel.take(retry)).done, true);
    assert.equal((await other.findMessage(reviewId, b.message.messageId)).thread.messages.length, 2);
}

test("a repository guideline stays proposed while another provider edits the checkout", async t => {
    const f = await fixture(t, null);
    const file = ".github/copilot-instructions.md";
    await mkdir(path.join(f.root, ".github"));
    await f.write(file, "Original instructions\n");
    const store = new Store(f.service.store.root);
    const settings = new SettingsService({ store });
    await settings.update(f.root, {
        autoSaveLearnedRules: true,
        instructionMappings: [{ pathPrefix: "", instructionRoot: "", splitLanguageSpecific: false }],
    });
    const other = new ReviewService({ store, settings, autoSaveLearnedRules: async root => (await settings.get(root)).autoSaveLearnedRules });
    const reviewId = await other.ensureReview({ repoPath: f.root, base: "main", scope: "all" });
    let dispatch = "";
    const learner = new Delivery({
        service: other, commentConcurrency: async root => commentConcurrencyLimit(await settings.get(root)),
        send: async options => { dispatch = options.prompt; return "learn"; },
    });
    await f.send(await f.newThread("Update the repository instructions."));
    const run = f.runId();
    const [editor] = (await f.delivery.parallel.take(run)).jobs;
    await f.delivery.parallel.finish(run, editor.jobId, { ...proposed, body: `Update ${file}.` });
    assert.equal((await f.delivery.parallel.take(run)).edit?.jobId, editor.jobId);
    const original = await f.read(file);

    const rule = "Preserve existing instructions.";
    const { thread, message } = await other.createThread(reviewId, { kind: "overview", body: `/learn ${rule}` });
    await learner.deliver(reviewId, thread.threadId, message.messageId, "learner");
    const learnRun = dispatchId(dispatch);
    const [job] = (await learner.parallel.take(learnRun)).jobs;
    await learner.parallel.finish(learnRun, job.jobId, { ...answered, verification: "The diff preserves all existing instructions.", lessons: [{ rule, scope: "repo" }] });
    assert.equal((await learner.parallel.take(learnRun)).done, true);
    const [lesson] = (await other.getReview(reviewId)).lessons;
    assert.equal(lesson.status, "proposed");
    assert.match(lesson.saveError ?? "", /applying|being applied/i);
    assert.equal(await f.read(file), original);
    const save = () => other.saveLesson(reviewId, lesson.lessonId, { scope: "repo", rule });
    await assert.rejects(save(), /applying|being applied/i);

    await f.write(file, original + "Coordinator edit\n");
    const ownRule = "Keep instructions concise.";
    assert.equal((await f.delivery.parallel.finish(run, editor.jobId, { ...changed, lessons: [{ rule: ownRule }] })).outcome, "changed");
    assert.equal((await f.delivery.parallel.take(run)).done, true);
    assert.equal((await f.service.getReview(f.reviewId)).lessons[0].status, "saved");
    assert.equal((await save()).status, "saved");
    assert.equal(await f.read(file), `${original}Coordinator edit\n\n- ${ownRule}\n\n- ${rule}\n`);
});

test("a missing checkout does not lose the reply or auto-save its guideline", async t => {
    const f = await fixture(t);
    const service = new ReviewService({ store: f.service.store, autoSaveLearnedRules: async () => true });
    const { thread, message } = await f.newThread("/learn Preserve replies.");
    await rename(f.root, `${f.root}-moved`);
    await service.addMessage(f.reviewId, thread.threadId, {
        author: "agent", inReplyTo: message.messageId, body: "Proposed.", lessons: [{ rule: "Preserve replies." }],
    });
    const review = await service.getReview(f.reviewId);
    assert.equal(review.threads[0].messages[0].delivery?.state, "replied");
    assert.equal(review.lessons[0].status, "proposed");
    assert.match(review.lessons[0].saveError ?? "", /checkout unavailable/i);
});

test("re-analyze a stale proposal after an earlier edit and after a user's concurrent edit", async t => {
    const f = await fixture(t);
    const [a, b] = await Promise.all([f.newThread("Update a"), f.newThread("Update a and b")]);
    await f.send(a);
    await f.send(b);
    const run = f.runId();
    const wave = await f.delivery.parallel.take(run);
    const [first, second] = wave.jobs;
    for (const job of wave.jobs) await f.delivery.parallel.finish(run, job.jobId, proposed);
    assert.equal((await f.delivery.parallel.take(run)).edit?.jobId, first.jobId);
    await f.write("a.txt", "first edit");
    assert.equal((await f.delivery.parallel.finish(run, first.jobId, changed)).outcome, "changed");
    const next = await f.delivery.parallel.take(run);
    assert.equal(next.edit, undefined);
    assert.equal(next.jobs[0].jobId, second.jobId);
    await f.delivery.parallel.finish(run, second.jobId, proposed);
    await f.write("a.txt", "user changed it");
    assert.equal((await f.delivery.parallel.take(run)).jobs[0].jobId, second.jobId);
    await f.delivery.parallel.finish(run, second.jobId, { outcome: "needs-input", body: "The updated requirements conflict." });
    assert.equal(await f.read("a.txt"), "user changed it");
    assert.equal(await f.read("b.txt"), "committed");
    assert.deepEqual(await f.delivery.parallel.take(run), { done: true, jobs: [] });
    for (const entry of [a, b]) {
        const thread = (await f.service.findMessage(f.reviewId, entry.message.messageId)).thread;
        assert.equal(thread.messages.filter(msg => msg.author === "agent" && msg.inReplyTo === entry.message.messageId).length, 1);
    }
});

for (const approveBeforeEdit of [true, false]) {
    test(`approved findings recheck in the serialized edit (${approveBeforeEdit ? "unrelated edit" : "relevant edit"})`, async t => {
        const f = await fixture(t);
        const models = ["model-a", "model-b"];
        const agent = new AgentReview({ service: f.service, settings: f.settings,
            host: scriptedHost({ owner: "review-owner", send: async () => "review-kickoff" }) });
        const findingOutcome = new FindingOutcome(f.service, () => "review-owner");
        const review = await agent.start(f.reviewId, { models, focus: "review", transport: "background", triageMode: "off", revisionId: "r1" }, "parallel-test");
        await agent.report(f.reviewId, {
            runId: review.runId, model: models[0], summary: "Fixture source inspection.", findings: [{
                kind: "line", path: "a.txt", side: "new", startLine: 1, body: "Restore the required value.",
                category: "bug", severity: "required", assessment: "confirmed",
                evidence: { source: "a.txt:1", baseline: "The previous value satisfied the requirement.", validation: "Fixture source comparison." },
            }],
        });
        await agent.report(f.reviewId, { runId: review.runId, model: models[1], summary: "Fixture source inspection.", findings: [] });
        await agent.finalize(f.reviewId, {
            runId: review.runId, participants: models.map(model => ({ model, response: "Confirmed." })), groups: [{
                kind: "finding", sources: [{ model: models[0], index: 0 }],
                votes: models.map(model => ({ model, decision: "agree", severity: "required", criticality: "medium", discussion: "Confirmed.", rationale: "Confirmed." })),
            }],
        });
        const thread = (await f.service.getReview(f.reviewId)).threads[0];
        let approval = approveBeforeEdit ? await findingOutcome.approve(f.reviewId, thread.threadId, "r1") : undefined;
        await f.write("a.txt", "different current code");
        await f.service.refresh(f.reviewId);
        if (!approval) approval = await findingOutcome.approve(f.reviewId, thread.threadId, "r2", false, true);
        await f.delivery.deliver(f.reviewId, thread.threadId, approval.messageId, "parallel-test");
        const run = f.runId();
        const wave = await f.delivery.parallel.take(run);
        assert.equal(wave.jobs.length, 1, "an approved finding is reanalyzed instead of rejected for its old anchor");
        const job = wave.jobs[0];
        assert.match(job.prompt, /Revalidate this finding against the current code, affected callers and dependencies/);
        assert.match(job.prompt, /Originally commented code/);
        assert.equal((await f.service.findMessage(f.reviewId, approval.messageId)).thread.location?.state, "outdated");
        await f.delivery.parallel.finish(run, job.jobId, proposed);
        await f.write(approveBeforeEdit ? "b.txt" : "a.txt", "another concurrent edit");
        const recheck = await f.delivery.parallel.take(run);
        assert.deepEqual(recheck.jobs, [], "a revision change does not restart an approved finding's worker");
        assert.equal(recheck.edit?.jobId, job.jobId);
        assert.match(recheck.edit?.prompt ?? "", /Revalidate this finding against the current code, affected callers and dependencies/);
        assert.match(recheck.edit?.prompt ?? "", /Unrelated edits, formatting, and line movement alone do not invalidate/);
        assert.match(recheck.edit?.prompt ?? "", /already-fixed|no-longer-applies/);
        assert.deepEqual(await f.delivery.parallel.take(run), { done: false, jobs: [] }, "rechecking and editing retain the single-writer slot");
        if (approveBeforeEdit) {
            assert.equal((await f.delivery.parallel.finish(run, job.jobId, changed)).outcome, "blocked",
                "an unrelated edit before admission is not evidence that the coordinator changed anything");
        } else {
            await f.write("a.txt", "verified fix on current code");
            assert.equal((await f.delivery.parallel.finish(run, job.jobId, changed)).outcome, "changed");
        }
        assert.deepEqual(await f.delivery.parallel.take(run), { done: true, jobs: [] });
        assert.equal(await f.read("untracked.txt"), "user untracked");
        const followUp = await f.service.addMessage(f.reviewId, thread.threadId, { author: "user", body: "Discuss the original snippet." });
        await f.delivery.deliver(f.reviewId, thread.threadId, followUp.message.messageId, "parallel-test");
        assert.deepEqual(await f.delivery.parallel.take(f.runId()), { done: true, jobs: [] });
        assert.match((await f.service.findMessage(f.reviewId, followUp.message.messageId)).message.delivery?.error ?? "", /context is stale/,
            "an ordinary follow-up does not inherit the original message's approval");
    });
}

test("default parallel /learn verifies the fix across the change before saving the guideline", async t => {
    const f = await fixture(t, null);
    const rule = "Put the summary first in text reports.";
    const comment = await f.service.createThread(f.reviewId, {
        kind: "file", path: "a.txt", body: `/learn ${rule}`,
    });
    await f.send(comment);
    const run = f.runId();
    const take = () => f.delivery.parallel.take(run);
    const [job] = (await take()).jobs;
    const lessons = [{ scope: "repo", rule, sourceMessageId: comment.message.messageId }];
    const finish = (report: Parameters<typeof f.delivery.parallel.finish>[2]) => f.delivery.parallel.finish(run, job.jobId, report);
    await assert.rejects(finish({ ...changed, lessons }), /proposed.*take_comment_workers/);
    await assert.rejects(finish({ ...answered, lessons }), /verification/);
    assert.equal((await finish({ outcome: "proposed", body: "Move the summary in a.txt and untracked.txt.", lessons })).outcome, "proposed");
    assert.match(job.prompt, /other changed files/);
    assert.doesNotMatch(job.prompt, /not a file-edit plan|separate comment/);
    const { edit } = await take();
    assert.ok(edit);
    assert.equal(edit.jobId, job.jobId);
    assert.match(edit.prompt, /other changed files/);
    assert.equal((await f.service.getReview(f.reviewId)).lessons.length, 0);
    await assert.rejects(f.read(".github/copilot-instructions.md"), { code: "ENOENT" });
    await f.write("a.txt", "Summary\nuser uncommitted");
    await f.write("untracked.txt", "Summary\nuser untracked");
    await assert.rejects(finish({ ...changed, verification: "" }), /verification/);
    const verification = "Checked both changed reports.";
    assert.equal((await finish({ ...changed, verification })).outcome, "changed");
    assert.deepEqual(await take(), { done: true, jobs: [] });
    const { threads: [thread], lessons: [lesson] } = await f.service.getReview(f.reviewId);
    assert.equal(thread.status, "resolved");
    assert.equal(thread.messages.length, 2);
    const reply = thread.messages[1];
    assert.equal(reply.inReplyTo, comment.message.messageId);
    assert.equal(reply.verification, verification);
    assert.deepEqual(reply.lessonIds, [lesson.lessonId]);
    assert.deepEqual([lesson.rule, lesson.sourceMessageId, lesson.status, lesson.savedTo],
        [rule, comment.message.messageId, "saved", ".github/copilot-instructions.md"]);
    assert.ok((await f.read(".github/copilot-instructions.md")).includes(rule));
});

test("an unverified /learn edit cannot save a rule or resolve the thread", async t => {
    const f = await fixture(t, null);
    await f.send(await f.newThread("/learn Move the summary to the top."));
    const run = f.runId();
    const [job] = (await f.delivery.parallel.take(run)).jobs;
    await f.delivery.parallel.finish(run, job.jobId, proposed);
    assert.equal((await f.delivery.parallel.take(run)).edit?.jobId, job.jobId);
    const result = await f.delivery.parallel.finish(run, job.jobId, { ...changed, lessons: [{ rule: "Summary first." }] });
    assert.equal(result.outcome, "blocked");
    const review = await f.service.getReview(f.reviewId);
    assert.equal(review.threads[0].status, "active");
    assert.equal(review.lessons.length, 0);
});

test("an unclear /learn request can ask for clarification without inventing a lesson", async t => {
    const f = await fixture(t, null);
    const comment = await f.newThread("/learn Move this to the top.");
    await f.send(comment);
    const run = f.runId();
    const [job] = (await f.delivery.parallel.take(run)).jobs;
    await assert.rejects(f.delivery.parallel.finish(run, job.jobId, { ...answered, verification: "Already done." }), /lessons/);
    const result = await f.delivery.parallel.finish(run, job.jobId, { outcome: "needs-input", body: "Which declaration should come first?" });
    assert.equal(result.outcome, "needs-input");
    const review = await f.service.getReview(f.reviewId);
    assert.equal(review.threads[0].messages.length, 2);
    assert.equal(review.lessons.length, 0);
    assert.equal((await f.delivery.parallel.take(run)).done, true);
});

test("a coordinator can report a real blocker without requesting an edit", async t => {
    const f = await fixture(t, null);
    const comment = await f.newThread("Change a.txt.");
    await f.send(comment);
    const run = f.runId();
    const [job] = (await f.delivery.parallel.take(run)).jobs;
    const blocker = { outcome: "blocked", body: "The checkout is unavailable.", verification: "Coordinator could not access the checkout." };
    await f.delivery.parallel.finish(run, job.jobId, blocker);
    assert.deepEqual(await f.delivery.parallel.take(run), { done: true, jobs: [] });
    const [thread] = (await f.service.getReview(f.reviewId)).threads;
    assert.equal(thread.status, "active");
    assert.equal(thread.messages[1].body, blocker.body);
    assert.equal(thread.messages[1].outcome, "blocked");
});

test("/explain stays a question and an interrupted host turn never runs serially", async t => {
    const f = await fixture(t);
    const a = await f.newThread("/explain the edit");
    await f.send(a);
    const run = f.runId();
    const wave = await f.delivery.parallel.take(run);
    const [job] = wave.jobs;
    await assert.rejects(f.delivery.parallel.finish(run, job.jobId, proposed), /\/explain.*answered/);
    assert.equal((await f.delivery.parallel.finish(run, job.jobId, answered)).outcome, "answered");
    assert.equal(await f.read("a.txt"), "user uncommitted");
    const waiting = await f.newThread("Another question");
    await f.send(waiting);
    await f.delivery.onIdle();
    const status = (await f.service.findMessage(f.reviewId, waiting.message.messageId)).message.delivery;
    assert.equal(status?.state, "no-reply");
    assert.match(status?.error ?? "", /host worker support/);
    assert.equal(f.sent.length, 2, "the queued comment immediately wakes the current run");
    assert.equal((await f.delivery.deliver(f.reviewId, waiting.thread.threadId, waiting.message.messageId, "parallel-test", { retry: true })).delivered, true);
    assert.equal(f.sent.length, 3);
});
