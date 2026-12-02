// Extension: self-review
// PR-style inline review of local git changes. Comments are delivered to the agent as
// conversation messages; the agent answers in-thread with the `reply` action and, depending on the
// repository's auto-save setting, proposes or saves guidelines drawn from the feedback.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile, stat } from "node:fs/promises";
import { joinSession, createCanvas, CanvasError } from "@github/copilot-sdk/extension";
import type { Canvas, CanvasAction, CanvasJsonSchema } from "@github/copilot-sdk/extension";
import { Store, migrateLegacyDataRoot } from "./lib/store.mjs";
import { parseExtensionVersion } from "./lib/extension-version.mjs";
import { ReviewService, ReviewError, archivedThreadIds, THREAD_KINDS, THREAD_STATUSES, OUTCOMES, LESSON_STATUSES, SCOPES } from "./lib/review-service.mjs";
import { SettingsService } from "./lib/settings.mjs";
import { Delivery } from "./lib/delivery.mjs";
import { AgentReview, REVIEW_FOCUSES, FINDING_ASSESSMENTS, FINDING_SEVERITIES, EVIDENCE_FIELDS } from "./lib/agent-review.mjs";
import { startReviewServer } from "./lib/server.mjs";
import { settingsActions } from "./lib/settings-actions.mjs";
import { completionHooks } from "./lib/completion-guidance.mjs";
import { CRITICALITY_LEVELS, isRecord, TRIAGE_MODES } from "./web/contracts.mjs";
import { ReviewSkills } from "./lib/review-skills.mjs";

const CANVAS_ID = "self-review";
const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "web");
const MODULE_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DISTRIBUTION_DIRECTORY = path.basename(MODULE_DIRECTORY) === "dist" ? MODULE_DIRECTORY : path.join(MODULE_DIRECTORY, "dist");
const VERSION_FILE = path.join(DISTRIBUTION_DIRECTORY, "version.json");
// version.json is rewritten only when the build fingerprint changes, so its file date is the build date
// without adding a timestamp that would make the committed distribution non-reproducible.
const extensionVersion = {
    ...parseExtensionVersion(JSON.parse(await readFile(VERSION_FILE, "utf8")) as unknown),
    builtAt: (await stat(VERSION_FILE)).mtime.toISOString(),
};
const REPO_FIELDS: readonly string[] = ["repoPath", "base", "paths", "exclude", "includeUntracked", "context"];
type Session = Awaited<ReturnType<typeof joinSession>>;
type OpenContext = Parameters<Canvas["open"]>[0];
type ActionContext = Parameters<CanvasAction["handler"]>[0];
type ReviewServer = Awaited<ReturnType<typeof startReviewServer>>;

interface InstanceEntry {
    reviewId: string;
    server: ReviewServer | null;
    ready: Promise<ReviewServer> | null;
}

let session: Session | null = null;
const log = (message: string, level: "info" | "warning" | "error" = "info"): void => {
    try {
        const pending = session?.log(message, { level });
        pending?.catch?.(() => {});
    } catch {
        // Logging must never break a handler.
    }
};

const store = new Store();
const settings = new SettingsService({ store, log });
const autoSaveLearnedRules = async (repoRoot: string) => (await settings.get(repoRoot)).autoSaveLearnedRules;
const service = new ReviewService({ store, settings, log, autoSaveLearnedRules });
// instanceId -> { reviewId, server, ready }
const instances = new Map<string, InstanceEntry>();
const openReviewIds = (): Set<string> => new Set([...instances.values()].map((entry) => entry.reviewId));
const send = (options: Parameters<Session["send"]>[0]): Promise<string> => {
    if (!session) throw new Error("Self Review session is not ready.");
    return session.send(options);
};
const delivery = new Delivery({
    service,
    log,
    send,
    reviewIds: openReviewIds,
    autoSaveLearnedRules,
    commentConcurrency: async (repoRoot) => (await settings.get(repoRoot)).commentConcurrency ?? 1,
    sessionId: () => session?.sessionId,
});
const reviewSkills = new ReviewSkills({ store });
const agentReview = new AgentReview({
    service, settings, reviewSkills, send, sessionId: () => session?.sessionId, log,
    isSessionBusy: () => delivery.busy !== false,
    subscribeUsage: handler => {
        if (!session) throw new Error("Self Review session is not ready.");
        return session.on("assistant.usage", handler);
    },
    tasks: () => {
        if (!session) throw new Error("Self Review session is not ready.");
        return session.rpc.tasks;
    },
    messageTools: () => {
        if (!session?.rpc.tools?.execute) throw new Error("This host does not support stop-aware reviewer message dispatch.");
        return session.rpc.tools;
    },
    withdrawQueued: async messageId => {
        if (!session) throw new Error("Self Review session is not ready.");
        const queue = session.rpc.queue;
        const item = (await queue.pendingItems()).items.find(entry => entry.messageId === messageId);
        return item ? (await queue.removeAt({ id: item.id })).removed : false;
    },
    wasKickoffConsumed: async messageId => {
        if (!session) throw new Error("Self Review session is not ready.");
        return (await session.getEvents()).some(event => event.type === "user.message" && event.data.messageId === messageId);
    },
});
const reviewIdsForLifecycle = () => new Set([...openReviewIds(), ...agentReview.pendingStopReviewIds]);

// A sub-session run's root records the consensus decisions from another process; this conversation
// then delivers the fixes its automatic policy approves, once per thread.
const automaticFixAttempts = new Set<string>();
const automaticFixReviews = new Set<string>();
async function deliverAutomaticFixes(reviewId: string): Promise<void> {
    if (automaticFixReviews.has(reviewId)) return;
    automaticFixReviews.add(reviewId);
    try {
        for (const fix of await agentReview.automaticFixes(reviewId)) {
            const key = `${reviewId}:${fix.threadId}`;
            if (automaticFixAttempts.has(key)) continue;
            automaticFixAttempts.add(key);
            try {
                const approved = await agentReview.approve(reviewId, fix.threadId, fix.revisionId, true);
                await delivery.deliver(reviewId, fix.threadId, approved.messageId, fix.instanceId);
            } catch (error) {
                log(`self-review: automatic fix for ${fix.threadId} needs attention: ${errorMessage(error)}`, "warning");
            }
        }
    } finally {
        automaticFixReviews.delete(reviewId);
    }
}
service.on("changed", ({ reviewId, reason }: { reviewId: string; reason: string }) => {
    if (reason !== "agent-review" && reason !== "store") return;
    deliverAutomaticFixes(reviewId).catch((error: unknown) => log(`self-review: automatic fix delivery failed: ${errorMessage(error)}`, "warning"));
});

// Comments a stopped provider claimed but never sent become failed so the reviewer can resend them.
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function recoverClaims(reviewId: string): void {
    service.recoverAbandonedClaims(reviewId).catch((error: unknown) => log(`self-review: claim recovery failed for ${reviewId}: ${errorMessage(error)}`, "warning"));
    agentReview.recover(reviewId).catch((error: unknown) => log(`self-review: review recovery failed for ${reviewId}: ${errorMessage(error)}`, "warning"));
}

function toCanvasError(error: unknown): CanvasError {
    if (error instanceof CanvasError) return error;
    if (error instanceof ReviewError) return new CanvasError(error.code, error.message);
    return new CanvasError("internal", errorMessage(error));
}

const guarded = (fn: CanvasAction["handler"]): CanvasAction["handler"] => async (ctx) => {
    try {
        return await fn(ctx);
    } catch (error) {
        throw toCanvasError(error);
    }
};

const guardedOpen = (fn: Canvas["open"]): Canvas["open"] => async (ctx) => {
    try {
        return await fn(ctx);
    } catch (error) {
        throw toCanvasError(error);
    }
};

function inputOf(ctx: Pick<OpenContext, "input"> | Pick<ActionContext, "input">): Record<string, unknown> {
    return isRecord(ctx.input) ? ctx.input : {};
}

async function reviewIdFor(ctx: Pick<OpenContext, "instanceId">, input: Record<string, unknown>): Promise<string> {
    if (input.reviewId !== undefined && input.reviewId !== "") {
        if (typeof input.reviewId !== "string") throw new CanvasError("invalid_input", "reviewId must be a string.");
        return input.reviewId;
    }
    const live = instances.get(ctx.instanceId)?.reviewId;
    if (live) return live;
    const mapped = await store.getInstanceReview(ctx.instanceId);
    if (mapped) return mapped;
    throw new CanvasError("invalid_input", `No review is associated with canvas instance ${ctx.instanceId}; pass reviewId or open the canvas first.`);
}

async function ensureServer(instanceId: string, reviewId: string): Promise<InstanceEntry> {
    let entry = instances.get(instanceId);
    if (!entry) {
        const created: InstanceEntry = { reviewId, server: null, ready: null };
        instances.set(instanceId, created);
        created.ready = startReviewServer({
            instanceId,
            getReviewId: () => created.reviewId,
            onReviewChange: async (nextId: string) => {
                created.reviewId = nextId;
                await store.setInstanceReview(instanceId, nextId);
                recoverClaims(nextId);
            },
            service,
            delivery,
            agentReview,
            extensionVersion,
            settings,
            reviewSkills,
            webRoot: WEB_ROOT,
            log,
        }).then(
            (server: ReviewServer) => {
                created.server = server;
                return server;
            },
            (error: unknown) => {
                instances.delete(instanceId);
                throw error;
            },
        );
        entry = created;
    }
    const switched = entry.reviewId !== reviewId;
    entry.reviewId = reviewId;
    if (!entry.ready) throw new Error(`Review server for ${instanceId} was not initialized.`);
    const server = await entry.ready;
    entry.server = server;
    await server.watchReview(reviewId);
    recoverClaims(reviewId);
    // A page that is already open keeps showing the previous review until told to reload.
    if (switched) service.changed(reviewId, "open");
    return entry;
}

async function openReview(ctx: OpenContext): Promise<Awaited<ReturnType<Canvas["open"]>>> {
    const input = inputOf(ctx);
    if (input.title !== undefined && typeof input.title !== "string") throw new CanvasError("invalid_input", "title must be a string.");
    const title = input.title;
    const cwd = ctx.session?.workingDirectory || process.cwd();
    const hasRepoFields = REPO_FIELDS.some((k) => input[k] !== undefined);
    let reviewId: string;
    if (input.reviewId || hasRepoFields) {
        reviewId = await service.ensureReview(input, { cwd });
    } else {
        const mapped = await store.getInstanceContext(ctx.instanceId);
        const previous = instances.get(ctx.instanceId)?.reviewId ?? mapped?.reviewId;
        if (previous) {
            try {
                reviewId = await service.ensureReview({ reviewId: previous, title, scope: input.scope }, { cwd });
            } catch (error) {
                if (!(error instanceof ReviewError) || (error.code !== "not_found" && error.code !== "unsupported")) throw error;
                if (error.code === "unsupported") {
                    // The panel last showed a retired single-commit review: return to the review it was opened from, or the repository's default review.
                    const retired = await service.getReview(previous);
                    const origin = mapped?.reviewId === previous ? mapped.returnReviewId : null;
                    if (origin) {
                        try {
                            reviewId = await service.ensureReview({ reviewId: origin, title, scope: input.scope }, { cwd });
                        } catch (originError) {
                            if (!(originError instanceof ReviewError) || originError.code !== "not_found") throw originError;
                        }
                    }
                    // Keep the retired review's pathspecs so the fallback never widens what the panel shows.
                    reviewId ??= await service.ensureReview(
                        { repoPath: retired.repoRoot, paths: retired.paths, exclude: retired.exclude, scope: input.scope },
                        { cwd },
                    );
                    log(`self-review: ${error.message} This panel now shows ${reviewId}.`, "warning");
                }
            }
        }
        reviewId ??= await service.ensureReview(input, { cwd });
    }
    await store.setInstanceReview(ctx.instanceId, reviewId);
    const entry = await ensureServer(ctx.instanceId, reviewId);
    if (!entry.server) throw new Error(`Review server for ${ctx.instanceId} did not start.`);
    const review = await service.getReview(reviewId);
    const archived = archivedThreadIds(review);
    const active = review.threads.filter((t) => t.status === "active" && !archived.has(t.threadId)).length;
    return {
        title: `Review: ${review.title}`,
        url: entry.server.url,
        status: `${review.currentRevisionId ?? "no revision"} · ${active} active thread${active === 1 ? "" : "s"}`,
    };
}

async function closeInstance(ctx: NonNullable<Canvas["onClose"]> extends (context: infer T) => unknown ? T : never): Promise<void> {
    const entry = instances.get(ctx.instanceId);
    if (!entry) return;
    instances.delete(ctx.instanceId);
    try {
        await entry.ready;
        await entry.server?.close();
    } catch (error) {
        log(`self-review: failed to close ${ctx.instanceId}: ${errorMessage(error)}`, "warning");
    }
}

function requireString(input: Record<string, unknown>, name: string): string {
    if (typeof input[name] !== "string" || !input[name].trim()) throw new CanvasError("invalid_input", `${name} is required.`);
    return input[name];
}

const reviewIdProp: CanvasJsonSchema = { type: "string", description: "Review id. Defaults to the review shown in this canvas instance." };
const LINE_ESTIMATE_SCHEMA: CanvasJsonSchema = { type: "object", properties: {
    ranges: { type: "array", maxItems: 20, items: { type: "object", properties: {
        path: { type: "string", minLength: 1 }, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 },
    }, required: ["path", "startLine", "endLine"], additionalProperties: false } },
    replacementLines: { type: "integer", minimum: 0, maximum: 1000000 },
}, required: ["ranges", "replacementLines"], additionalProperties: false };
const lessonDestination: CanvasJsonSchema = {
    type: "object",
    description: "Suggested repository instruction destination; the reviewer confirms or edits it before saving.",
    properties: {
        kind: { type: "string", enum: ["general", "language"] },
        pathPrefix: { type: "string" },
        instructionRoot: { type: "string" },
        language: { type: "string" },
        applyTo: { type: "string" },
    },
    required: ["kind"],
    additionalProperties: false,
};
const actions: CanvasAction[] = [
    ...settingsActions({
        settings,
        guard: guarded,
        changed: () => {
            for (const reviewId of openReviewIds()) service.changed(reviewId, "agent-review-settings");
        },
    }),
    {
        name: "run_agent_review",
        description: `Only on an explicit user request, start parallel read-only reviewers; by default they run in review sub-sessions coordinated by one root sub-session. May consume credits. Read get_review for revisionId first. For a review-and-fix request use the user's selected or saved fix policy; for a read-only request set off, even with saved defaults. Never broaden a request only to review changes.`,
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                revisionId: { type: "string" },
                models: { type: "array", minItems: 2, maxItems: 4, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 120 } },
                focus: { type: "string", enum: REVIEW_FOCUSES },
                triageMode: { type: "string", enum: [...TRIAGE_MODES], description: "auto: approve all eligible recommended fixes; required: only Critical or Required merge priorities; ask: triage but require manual approval; off: read-only without triage. With useDefaults only off may override." },
                intent: { type: "string", maxLength: 4000, description: "Optional goal, acceptance criteria, spec references, or review guidance; not permission to edit. The canvas shows it to the author: write one or two plain sentences, citing issues (#N) instead of restating implementation details." },
                skillNames: { type: "array", maxItems: 3, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 240 }, description: "Per-run override of bundled review skills (code-review-and-quality, code-simplification, ponytail-review). Empty array explicitly opts out; omission uses saved skill defaults, which are all three until changed." },
                transport: { type: "string", enum: ["sessions", "background"], description: "sessions (default): a root sub-session runs one reviewer sub-session per model and a consensus sub-session. background: this conversation's background agents." },
                keepSessions: { type: "boolean", description: "Sub-session runs: keep the review sub-sessions afterwards for inspection (default true)." },
                useDefaults: { const: true, description: "Use the user's saved models, focus, and guidance instead of supplying them." },
            },
            required: ["revisionId"],
            oneOf: [
                { required: ["models", "focus"], not: { required: ["useDefaults"] } },
                { required: ["useDefaults"], not: { anyOf: [{ required: ["models"] }, { required: ["focus"] }, { required: ["intent"] }] } },
            ],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.start(await reviewIdFor(ctx, input), input, ctx.instanceId);
        }),
    },
    {
        name: "record_review_triage",
        description: "Owning coordinator only. Register the real child session, then relay its actual decisions for every published finding using that same ID. Automatic mode delivers only eligible fixes. An unavailable child is an error, not a substitute assessment.",
        inputSchema: {
            type: "object", required: ["runId"], additionalProperties: false,
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, childSessionId: { type: "string", minLength: 1, maxLength: 200 },
                error: { type: "string", minLength: 1, maxLength: 2000 },
                decisions: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["threadId", "decision", "reason"],
                    properties: { threadId: { type: "string" }, decision: { type: "string", enum: ["fix", "skip", "ask"] }, reason: { type: "string", minLength: 1, maxLength: 2000 } } } },
            },
        },
        handler: guarded(async ctx => {
            const input = inputOf(ctx);
            const reviewId = await reviewIdFor(ctx, input);
            const { fixes, revisionId } = await agentReview.recordTriage(reviewId, input);
            const outcomes = [];
            for (const threadId of fixes) {
                try {
                    const approved = await agentReview.approve(reviewId, threadId, revisionId, true);
                    outcomes.push({ threadId, ...await delivery.deliver(reviewId, threadId, approved.messageId, ctx.instanceId) });
                } catch (error) {
                    if (!(error instanceof ReviewError) || error.code !== "conflict") throw error;
                    outcomes.push({ threadId, needsAttention: error.message });
                }
            }
            return { outcomes };
        }),
    },
    {
        name: "get_agent_review",
        description: "Read pinned review input and base/head commits. Omit path for inventory; pass path and hunkIndex for each hunk, or side old/new and optional startLine for 400 full-file lines. Follow content.nextStartLine; unavailable content is a verification limit. Excludes held drafts.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, path: { type: "string" }, hunkIndex: { type: "integer", minimum: 0 },
                side: { type: "string", enum: ["old", "new"] }, startLine: { type: "integer", minimum: 1 },
            },
            required: ["runId"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.input(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "report_agent_review",
        description: "Record a selected model's initial findings and evidence after validation. Findings remain unpublished until all selected reviewers discuss and vote.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, model: { type: "string" },
                error: { type: "string", minLength: 1, maxLength: 4000 },
                notCreated: { const: true, description: "Root only: the creation request failed and you verified that it created no reviewer session. Not for reviewer errors or uncertain creation outcomes." },
                ponytail: {
                    type: "object", additionalProperties: false,
                    description: "Runs started before Ponytail became simplification findings only; current runs reject it.",
                    properties: {
                        status: { type: "string", enum: ["used", "unavailable"] },
                        summary: { type: "string", minLength: 1, maxLength: 4000 },
                        benefits: { type: "array", maxItems: 5, items: {
                            type: "object", additionalProperties: false,
                            properties: {
                                proposal: { type: "string", minLength: 1, maxLength: 2000 },
                                benefit: { type: "string", minLength: 1, maxLength: 2000 },
                                lineEstimate: LINE_ESTIMATE_SCHEMA,
                                evidence: { type: "object", properties: Object.fromEntries(EVIDENCE_FIELDS.map((key) => [key, { type: "string", minLength: 1, maxLength: 2000 }])), required: EVIDENCE_FIELDS, additionalProperties: false },
                            }, required: ["proposal", "benefit", "evidence"],
                        } },
                    }, required: ["status", "summary", "benefits"],
                },
                summary: { type: "string", minLength: 1, maxLength: 4000, description: "Actual coverage, skills used, checks performed, and verification limits. Required with findings, including an empty array." },
                findings: {
                    type: "array", maxItems: 20,
                    items: {
                        type: "object",
                        properties: {
                            kind: { type: "string", enum: ["overview", "file", "line"] },
                            category: { type: "string", enum: ["bug", "suggestion", "simplification"] },
                            severity: { type: "string", enum: FINDING_SEVERITIES },
                            assessment: { type: "string", enum: FINDING_ASSESSMENTS },
                            evidence: {
                                type: "object",
                                properties: Object.fromEntries(EVIDENCE_FIELDS.map((key) => [key, { type: "string", minLength: 1, maxLength: 2000 }])),
                                required: EVIDENCE_FIELDS,
                                additionalProperties: false,
                            },
                            body: { type: "string", minLength: 1, maxLength: 8000 },
                            path: { type: "string" }, side: { type: "string", enum: ["old", "new"] },
                            startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 },
                            lineEstimate: { ...LINE_ESTIMATE_SCHEMA, description: "Simplification findings only: the added lines the remedy replaces and its new line count." },
                        },
                        required: ["kind", "category", "severity", "assessment", "evidence", "body"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["runId", "model"],
            oneOf: [
                { required: ["findings", "summary"], not: { required: ["error"] } },
                { required: ["error"], not: { anyOf: [{ required: ["findings"] }, { required: ["summary"] }] } },
            ],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.report(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "finalize_agent_review",
        description: "Record every selected reviewer's discussion and final votes for every consolidated candidate, or report a coordination failure. A failure with outstanding sub-session work enters stopping until complete_agent_review_stop confirms shutdown. Only unanimously agreed candidates are published.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                runId: { type: "string" },
                error: { type: "string", minLength: 1, maxLength: 4000 },
                participants: {
                    type: "array", minItems: 2, maxItems: 4,
                    items: { type: "object", properties: {
                        model: { type: "string" }, response: { type: "string", minLength: 1, maxLength: 4000 },
                    }, required: ["model", "response"], additionalProperties: false },
                },
                groups: {
                    type: "array", maxItems: 100,
                    items: { type: "object", properties: {
                        kind: { type: "string", enum: ["finding", "ponytail"] },
                        sources: { type: "array", minItems: 1, maxItems: 4, items: {
                            type: "object", properties: {
                                model: { type: "string" }, index: { type: "integer", minimum: 0 },
                            }, required: ["model", "index"], additionalProperties: false,
                        } },
                        votes: { type: "array", minItems: 2, maxItems: 4, items: {
                            type: "object", properties: {
                                model: { type: "string" }, decision: { type: "string", enum: ["agree", "disagree", "uncertain"] },
                                severity: { type: "string", enum: FINDING_SEVERITIES },
                                criticality: { enum: [...CRITICALITY_LEVELS, null], description: "Consequence if unfixed, separate from merge priority. Required on new agreeing finding votes; null when evidence is insufficient." },
                                discussion: { type: "string", minLength: 1, maxLength: 4000 },
                                rationale: { type: "string", minLength: 1, maxLength: 4000 },
                            }, required: ["model", "decision", "discussion", "rationale"], additionalProperties: false,
                        } },
                        triage: { type: "object", description: "Sub-session runs with a fix policy: the consensus session's decision for a finding group every reviewer agrees with.", properties: {
                            decision: { type: "string", enum: ["fix", "skip", "ask"] }, reason: { type: "string", minLength: 1, maxLength: 2000 },
                        }, required: ["decision", "reason"], additionalProperties: false },
                    }, required: ["kind", "sources", "votes"], additionalProperties: false },
                },
            },
            required: ["runId"],
            oneOf: [
                { required: ["groups", "participants"], not: { required: ["error"] } },
                { required: ["error"], not: { anyOf: [{ required: ["groups"] }, { required: ["participants"] }] } },
            ],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.finalize(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "join_agent_review",
        description: "Root review sub-session only: redeem the one-time grant from your kickoff to coordinate that agentic review run, and receive its steps.",
        inputSchema: {
            type: "object",
            properties: { reviewId: reviewIdProp, runId: { type: "string" }, grant: { type: "string", minLength: 1, maxLength: 200 } },
            required: ["runId", "grant"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.join(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "begin_agent_review_launch",
        description: "Root review sub-session only: call immediately before each create_session for a reviewer (with its model) or the consensus sub-session. A refusal means create no session.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, role: { type: "string", enum: ["reviewer", "consensus"] },
                model: { type: "string", minLength: 1, maxLength: 120 },
            },
            required: ["runId", "role"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.beginLaunch(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "record_agent_review_session",
        description: "Root review sub-session only: record the session ID of a reviewer (with its model) or the consensus sub-session you created.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, role: { type: "string", enum: ["reviewer", "consensus"] },
                model: { type: "string", minLength: 1, maxLength: 120 }, sessionId: { type: "string", minLength: 1, maxLength: 128 },
            },
            required: ["runId", "role", "sessionId"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return agentReview.recordSession(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "send_agent_review_message",
        description: "Recorded consensus sub-session only: send a discussion or vote request to a reviewer through the native host, preserving permissions. Refuses new work after Stop and tracks admitted sends until they finish.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" }, model: { type: "string", minLength: 1, maxLength: 120 },
                message: { type: "string", minLength: 1, maxLength: 200000 },
            },
            required: ["runId", "model", "message"],
            additionalProperties: false,
        },
        handler: guarded(async ctx => {
            const input = inputOf(ctx);
            return agentReview.sendConsensusMessage(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "stop_agent_review",
        description: "On the user's request, stop only this run. Withdraw a still-queued kickoff or cancel the run's background reviewers.",
        inputSchema: { type: "object", properties: { reviewId: reviewIdProp, runId: { type: "string" } }, required: ["runId"], additionalProperties: false },
        handler: guarded(async ctx => {
            const input = inputOf(ctx);
            return agentReview.stop(await reviewIdFor(ctx, input), requireString(input, "runId"));
        }),
    },
    {
        name: "complete_agent_review_stop",
        description: "Acknowledge a stop request only after every reviewer from that run has stopped and no further reviewer work can be dispatched. For a sub-session run, archive its review sub-sessions first; the provider confirms only once they have shut down.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp, runId: { type: "string" },
                notCreated: {
                    type: "array", maxItems: 21,
                    description: "Root review sub-session only: each launch you began whose create_session created no session.",
                    items: {
                        type: "object",
                        properties: { role: { type: "string", enum: ["reviewer", "consensus"] }, model: { type: "string", minLength: 1, maxLength: 120 } },
                        required: ["role"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["runId"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            if (typeof input.runId !== "string") throw new ReviewError("invalid_input", "runId is required.");
            return agentReview.acknowledgeStop(await reviewIdFor(ctx, input), input.runId, { notCreated: input.notCreated });
        }),
    },
    {
        name: "update_description",
        description: "Revise the local PR-style Overview description. Read get_review first and pass its description.version (0 if absent). Does not publish to a PR.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                body: { type: "string", minLength: 1, maxLength: 20000, description: "Markdown: purpose, behavior, scope, verification, and risks." },
                expectedVersion: { type: "integer", minimum: 0 },
            },
            required: ["body", "expectedVersion"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            return service.updateDescription(await reviewIdFor(ctx, input), input);
        }),
    },
    {
        name: "get_review",
        description: "Read the review: scope, git state, threads, lessons, and whether Auto-save learned rules is enabled. Held drafts are excluded; counts.drafts says how many there are.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                threadId: { type: "string", description: "Return only this thread." },
                includeResolved: { type: "boolean", description: "Include resolved/closed threads (default false)." },
            },
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            const review = await service.getReview(await reviewIdFor(ctx, input));
            const summary = service.summarize(review, {
                threadId: typeof input.threadId === "string" ? input.threadId : undefined,
                includeResolved: input.includeResolved === true,
            });
            return { ...summary, autoSaveLearnedRules: await autoSaveLearnedRules(review.repoRoot) };
        }),
    },
    {
        name: "take_comment_workers",
        description: "Take the next wave of read-only analysis jobs in the reviewed checkout, or a single edit for the coordinator. Only the coordinator writes, and only for an explicit edit request.",
        inputSchema: {
            type: "object", properties: { runId: { type: "string" } }, required: ["runId"], additionalProperties: false,
        },
        handler: guarded(ctx => delivery.parallel.take(requireString(inputOf(ctx), "runId"))),
    },
    {
        name: "finish_comment_worker",
        description: "Submit an analysis result (proposed queues a plan without replying) or a verified coordinator edit. Terminal results reply to the original comment.",
        inputSchema: {
            type: "object",
            properties: {
                runId: { type: "string" }, jobId: { type: "string" }, body: { type: "string" },
                outcome: { type: "string", enum: [...OUTCOMES, "proposed"] }, verification: { type: "string" },
                lessons: {
                    type: "array", items: {
                        type: "object", properties: {
                            lessonId: { type: "string" }, scope: { type: "string", enum: ["repo", "personal"] },
                            rule: { type: "string" }, status: { type: "string", enum: LESSON_STATUSES },
                            destination: lessonDestination,
                        }, additionalProperties: false,
                    },
                },
            },
            required: ["runId", "jobId", "body", "outcome"], additionalProperties: false,
        },
        handler: guarded(ctx => {
            const input = inputOf(ctx);
            return delivery.parallel.finish(requireString(input, "runId"), requireString(input, "jobId"), {
                body: requireString(input, "body"), outcome: requireString(input, "outcome"),
                verification: typeof input.verification === "string" ? input.verification : undefined, lessons: input.lessons,
            });
        }),
    },
    {
        name: "reply",
        description: "Post the agent's answer in its thread, once per delivered comment; for a submitted review, one reply per thread answers its new comments. A verified changed/already-fixed/no-longer-applies reply resolves the active thread when no user request remains unanswered.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                threadId: { type: "string" },
                inReplyTo: { type: "string", description: "messageId of the user comment being answered." },
                batchId: { type: "string", description: "Submission ID from the batch prompt. Omit for an individually delivered comment." },
                body: { type: "string", description: "Markdown. What changed (files/lines) or the answer." },
                outcome: { type: "string", enum: OUTCOMES },
                verification: { type: "string", description: "How the change or current-code recheck was verified. Nonempty evidence is required for automatic completion." },
                lessons: {
                    type: "array",
                    description: "Reusable guideline proposals. Self-Review handles saving and verification.",
                    items: {
                        type: "object",
                        properties: {
                            lessonId: { type: "string", description: "A guideline already listed for this thread; use it to record the reviewer's decision on it." },
                            sourceMessageId: { type: "string", description: "For a new guideline, the messageId of the originating comment answered by this reply. Required for /learn in a mixed batch. Omit when refining an existing lesson by lessonId." },
                            scope: { type: "string", enum: ["repo", "personal"] },
                            rule: { type: "string", description: "The guideline text. Required unless lessonId is given." },
                            status: { type: "string", enum: LESSON_STATUSES, description: "proposed (default), or declined if the reviewer rejects a proposal." },
                            destination: lessonDestination,
                        },
                        additionalProperties: false,
                    },
                },
                refresh: { type: "boolean", description: "Re-capture the diff after replying (default true)." },
            },
            required: ["threadId", "body", "outcome"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            const reviewId = await reviewIdFor(ctx, input);
            const threadId = requireString(input, "threadId");
            const { message } = await service.addMessage(reviewId, threadId, {
                author: "agent",
                body: input.body,
                outcome: input.outcome,
                verification: input.verification,
                inReplyTo: input.inReplyTo,
                batchId: input.batchId,
                lessons: input.lessons,
            });
            let revision = null;
            if (input.refresh !== false) {
                try {
                    revision = await service.refresh(reviewId);
                } catch (error) {
                    log(`self-review: refresh after reply failed: ${errorMessage(error)}`, "warning");
                }
            }
            return { ok: true, reviewId, threadId, messageId: message.messageId, revision };
        }),
    },
    {
        name: "start_thread",
        description: "Start an agent-authored thread (e.g. to flag a risk or ask the user a question about specific code). Not delivered back to the agent.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                kind: { type: "string", enum: THREAD_KINDS },
                body: { type: "string" },
                path: { type: "string", description: "Repo-relative path (required unless kind is overview)." },
                side: { type: "string", enum: ["new", "old"] },
                startLine: { type: "integer", minimum: 1 },
                endLine: { type: "integer", minimum: 1 },
            },
            required: ["kind", "body"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            const reviewId = await reviewIdFor(ctx, input);
            const { thread } = await service.createThread(reviewId, { ...input, author: "agent" });
            return { ok: true, reviewId, threadId: thread.threadId, location: thread.location };
        }),
    },
    {
        name: "set_thread_status",
        description: "Explicitly resolve, reactivate, or close a local discussion. Verified fixes already resolve automatically when all requests are answered. Reactivate preserves history without replaying an old automatic fix. Outdated alone is not addressed.",
        inputSchema: {
            type: "object",
            properties: {
                reviewId: reviewIdProp,
                threadId: { type: "string" },
                status: { type: "string", enum: THREAD_STATUSES },
            },
            required: ["threadId", "status"],
            additionalProperties: false,
        },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            const reviewId = await reviewIdFor(ctx, input);
            const thread = await service.setThreadStatus(reviewId, requireString(input, "threadId"), input.status);
            return { ok: true, threadId: thread.threadId, status: thread.status };
        }),
    },
    {
        name: "refresh",
        description: "Re-capture the working-tree diff so the canvas shows the latest code and threads are re-anchored.",
        inputSchema: { type: "object", properties: { reviewId: reviewIdProp }, additionalProperties: false },
        handler: guarded(async (ctx) => {
            const input = inputOf(ctx);
            const reviewId = await reviewIdFor(ctx, input);
            return { reviewId, ...(await service.refresh(reviewId)) };
        }),
    },
];

// Must finish before the store is first used; joinSession is what makes the store reachable.
const migration = await migrateLegacyDataRoot().then(
    (copied) => ({ copied } as const),
    (error: unknown) => ({ error } as const),
);

session = await joinSession({
    hooks: completionHooks,
    canvases: [
        createCanvas({
            id: CANVAS_ID,
            displayName: "Self review",
            description: "PR-style inline review of local git changes (the whole branch or only pending changes) with threaded discussion delivered to the agent.",
            inputSchema: {
                type: "object",
                properties: {
                    reviewId: { type: "string", description: "Reopen an existing review." },
                    repoPath: { type: "string", description: "Repository path (defaults to the session working directory)." },
                    base: { type: "string", description: "Base ref; with scope all, the diff is working tree vs merge-base(base, HEAD). Defaults to origin/HEAD, main, or master." },
                    scope: { type: "string", enum: SCOPES, description: "all (default): the whole branch or PR, working tree vs merge-base(base, HEAD). pending: only uncommitted changes, working tree vs HEAD. On an open review, the other scope opens its sibling review." },
                    title: { type: "string" },
                    paths: { type: "array", items: { type: "string" }, description: "Limit the review to these pathspecs." },
                    exclude: { type: "array", items: { type: "string" }, description: "Pathspecs to exclude, e.g. agency.toml." },
                    includeUntracked: { type: "boolean", description: "Include untracked files (default true)." },
                    context: { type: "integer", minimum: 0, maximum: 50, description: "Context lines around changes (default 5)." },
                },
                additionalProperties: false,
            },
            actions,
            open: guardedOpen(openReview),
            onClose: closeInstance,
        }),
    ],
});

if ("copied" in migration && migration.copied) log("self-review: copied review data from the Manual Review Canvas location.");
if ("error" in migration) log(`self-review: could not copy review data from the Manual Review Canvas location: ${errorMessage(migration.error)}`, "warning");

if (!session) throw new Error("Self Review failed to join the current session.");
session.on("user.message", (event) => {
    delivery.onUserMessage(event).catch((error: unknown) => log(`self-review: user.message handling failed: ${errorMessage(error)}`, "warning"));
    const messageId = event.data?.messageId;
    if (typeof messageId === "string") {
        for (const reviewId of reviewIdsForLifecycle()) {
            agentReview.onUserMessage(reviewId, messageId)
                .catch((error: unknown) => log(`self-review: agent review message tracking failed: ${errorMessage(error)}`, "warning"));
        }
    }
});
session.on("assistant.turn_start", () => delivery.setBusy(true));

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
session.on("session.idle", () => {
    delivery.onIdle().then(async () => {
        for (const reviewId of reviewIdsForLifecycle()) {
            await agentReview.onSessionIdle(reviewId);
            await deliverAutomaticFixes(reviewId);
        }
    }).catch((error: unknown) => log(`self-review: idle handling failed: ${errorMessage(error)}`, "warning"));
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        for (const reviewId of openReviewIds()) {
            service.refresh(reviewId).catch((error: unknown) => log(`self-review: refresh of ${reviewId} failed: ${errorMessage(error)}`, "warning"));
        }
    }, 500);
});
