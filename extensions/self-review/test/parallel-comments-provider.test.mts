import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { SendOptions } from "../src/lib/delivery.mjs";
import type { Review } from "../src/lib/review-service.mjs";
import { host, registerTestHost } from "./provider-host.mjs";

test("a busy canvas delivers a second independent reply while the first worker is still running", { timeout: 60_000 }, async t => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "sr-parallel-provider-")));
    const repo = path.join(home, "repo");
    const instanceId = "parallel-provider-test";
    process.env.HOME = process.env.USERPROFILE = home;
    registerTestHost();
    const { loadExtension, runGit } = await import("./modules.mjs");
    try {
        await runGit(home, ["init", "-q", "-b", "main", repo]);
        await runGit(repo, ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"]);
        await writeFile(path.join(repo, "notes.txt"), "one\ntwo\n");
        await writeFile(path.join(repo, "Rules.cs"), "class Rules {}\n");
        await loadExtension();
        const [canvas] = host.canvases;
        const page = new URL((await canvas.open({ instanceId, input: { repoPath: repo, scope: "pending" }, session: { workingDirectory: repo } })).url);
        try {
            async function api<T>(route: string, body?: object): Promise<T> {
                const response = await fetch(new URL(`/api/${route}`, page), {
                    method: body ? "POST" : "GET",
                    headers: { "Content-Type": "application/json", "X-MR-Token": page.searchParams.get("t")! },
                    body: body && JSON.stringify(body), signal: t.signal,
                });
                assert.equal(response.status, 200, `${route} returned ${response.status}`);
                return await response.json() as T;
            }
            const state = () => api<{ review: Review; session: { busy: boolean } }>("state");
            async function invoke<T>(name: string, input: Record<string, unknown>) {
                const action = canvas.actions.find(action => action.name === name);
                assert.ok(action, `provider registered ${name}`);
                return await action.handler({ instanceId, input }) as T;
            }
            async function startComment(body: string, file?: string) {
                // Subscribe before the HTTP request: delivery can beat the POST response.
                const [[options], comment] = await Promise.all([
                    once(host.events, "send", { signal: AbortSignal.any([t.signal, AbortSignal.timeout(15_000)]) }),
                    api<{ threadId: string; messageId: string }>("threads", file ? { kind: "file", path: file, body } : { kind: "overview", body }),
                ]);
                const { mode, prompt }: SendOptions = options;
                assert.equal(mode, "immediate", "a busy host must not queue this behind the current turn");
                const runId = /^\[self-review parallel:([^\]]+)\]/.exec(prompt)?.[1];
                assert.ok(runId, "dispatch names the coordinator run");
                host.events.emit("user.message", { data: { content: prompt } });
                const { jobs } = await invoke<{ jobs: { jobId: string; prompt: string }[] }>("take_comment_workers", { runId });
                assert.equal(jobs.length, 1, `a free slot should admit "${body}"`);
                assert.ok(jobs[0].prompt.includes(body));
                return { ...comment, runId, jobId: jobs[0].jobId };
            }
            const finish = ({ runId, jobId }: Awaited<ReturnType<typeof startComment>>, body: string) =>
                invoke("finish_comment_worker", { runId, jobId, outcome: "answered", body });
            function checkThread(review: Review, comment: { threadId: string; messageId: string }, reply?: string) {
                const messages = review.threads.find(thread => thread.threadId === comment.threadId)?.messages;
                assert.ok(messages);
                assert.equal(messages.find(m => m.messageId === comment.messageId)?.delivery?.state, reply ? "replied" : "processing");
                assert.deepEqual(messages.filter(m => m.author === "agent").map(m => [m.inReplyTo, m.body]),
                    reply ? [[comment.messageId, reply]] : []);
            }

            assert.equal((await invoke<{ autoSaveLearnedRules: boolean }>("get_review", {})).autoSaveLearnedRules, true);
            // Nothing saves a concurrency limit here: the provider's parallel default must admit both comments.
            await api("settings", { delivery: "immediate" });
            host.events.emit("assistant.turn_start");
            assert.equal((await state()).session.busy, true);
            const first = await startComment("Explain the first line.");
            const second = await startComment("Explain the second line.");
            assert.equal(second.runId, first.runId, "the second submission wakes the same run");
            await finish(second, "The second line is two.");
            const mid = await state();
            checkThread(mid.review, first);
            checkThread(mid.review, second, "The second line is two.");

            await finish(first, "The first line is one.");
            const end = await state();
            checkThread(end.review, first, "The first line is one.");
            checkThread(end.review, second, "The second line is two.");
            assert.deepEqual(await invoke("take_comment_workers", { runId: first.runId }), { done: true, jobs: [] });

            const edit = await startComment("Replace two with three in notes.txt.", "notes.txt");
            const report = (outcome: string, body: string, verification?: string) =>
                invoke("finish_comment_worker", { runId: edit.runId, jobId: edit.jobId, outcome, body, verification });
            await assert.rejects(report("changed", "Done.", "Worker checked."), /proposed.*take_comment_workers/);
            await assert.rejects(report("blocked", "My analysis task cannot write."), /coordinator.*proposed/i);
            checkThread((await state()).review, edit);
            await report("proposed", "Change line two and read it back.");
            const assignment = await invoke<{ edit: { jobId: string } }>("take_comment_workers", { runId: edit.runId });
            assert.equal(assignment.edit.jobId, edit.jobId);
            await writeFile(path.join(repo, "notes.txt"), "one\nthree\n");
            await assert.rejects(report("changed", "Updated notes.txt.", " "), /verification/);
            checkThread((await state()).review, edit);
            assert.equal(await readFile(path.join(repo, "notes.txt"), "utf8"), "one\nthree\n");
            await report("changed", "Updated notes.txt.", "Read back one and three.");
            const edited = (await state()).review;
            checkThread(edited, edit, "Updated notes.txt.");
            assert.equal(edited.threads.find(thread => thread.threadId === edit.threadId)?.status, "resolved");
            assert.deepEqual(await invoke("take_comment_workers", { runId: edit.runId }), { done: true, jobs: [] });

            const action = canvas.actions.find(item => item.name === "finish_comment_worker");
            assert.ok(action);
            const schema = action.inputSchema as {
                properties: { lessons: { items: { additionalProperties: boolean; properties: { destination?: unknown; sourceMessageId?: unknown } } } };
            };
            assert.equal(schema.properties.lessons.items.additionalProperties, false);
            assert.deepEqual(schema.properties.lessons.items,
                (canvas.actions.find(item => item.name === "reply")?.inputSchema as typeof schema).properties.lessons.items);
            assert.ok(schema.properties.lessons.items.properties.destination);
            assert.ok(schema.properties.lessons.items.properties.sourceMessageId);
            await api("settings", {
                autoSaveLearnedRules: true,
                instructionMappings: [{ pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true }],
            });
            const third = await startComment("/learn Keep repository-wide instructions concise.", "Rules.cs");
            await invoke("finish_comment_worker", {
                runId: third.runId, jobId: third.jobId, outcome: "answered", body: "No edits needed.",
                verification: "Neither changed file contains repository instructions.",
                lessons: [{ scope: "repo", sourceMessageId: third.messageId, rule: "Keep repository-wide instructions concise.", destination: { kind: "general" } }],
            });
            const lesson = (await state()).review.lessons.find(item => item.rule === "Keep repository-wide instructions concise.");
            assert.deepEqual([lesson?.status, lesson?.destination, lesson?.savedTo],
                ["saved", { kind: "general" }, ".github/copilot-instructions.md"]);
            assert.match(await readFile(path.join(repo, ".github", "copilot-instructions.md"), "utf8"),
                /Keep repository-wide instructions concise\./);
        } finally {
            await canvas.onClose({ instanceId });
        }
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
