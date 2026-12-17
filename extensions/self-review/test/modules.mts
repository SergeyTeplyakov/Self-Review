async function loadModule<T>(path: string): Promise<T> {
    return await import(new URL(path, import.meta.url).href) as T;
}

const anchors = await loadModule<typeof import("../src/lib/anchors.mjs")>("../dist/lib/anchors.mjs");
const agentReview = await loadModule<typeof import("../src/lib/agent-review.mjs")>("../dist/lib/agent-review.mjs");
const findingOutcome = await loadModule<typeof import("../src/lib/finding-outcome.mjs")>("../dist/lib/finding-outcome.mjs");
const hostSession = await loadModule<typeof import("../src/lib/host-session.mjs")>("../dist/lib/host-session.mjs");
const delivery = await loadModule<typeof import("../src/lib/delivery.mjs")>("../dist/lib/delivery.mjs");
const diff = await loadModule<typeof import("../src/lib/diff.mjs")>("../dist/lib/diff.mjs");
const gitModule = await loadModule<typeof import("../src/lib/git.mjs")>("../dist/lib/git.mjs");
const learnedRules = await loadModule<typeof import("../src/lib/learned-rules.mjs")>("../dist/lib/learned-rules.mjs");
const prompt = await loadModule<typeof import("../src/lib/prompt.mjs")>("../dist/lib/prompt.mjs");
const pullRequest = await loadModule<typeof import("../src/lib/pull-request.mjs")>("../dist/lib/pull-request.mjs");
const reviewService = await loadModule<typeof import("../src/lib/review-service.mjs")>("../dist/lib/review-service.mjs");
const reviewSkillsModule = await loadModule<typeof import("../src/lib/review-skills.mjs")>("../dist/lib/review-skills.mjs");
const server = await loadModule<typeof import("../src/lib/server.mjs")>("../dist/lib/server.mjs");
const webAssets = await loadModule<typeof import("../src/lib/web-assets.mjs")>("../dist/lib/web-assets.mjs");
const settings = await loadModule<typeof import("../src/lib/settings.mjs")>("../dist/lib/settings.mjs");
const settingsActionsModule = await loadModule<typeof import("../src/lib/settings-actions.mjs")>("../dist/lib/settings-actions.mjs");
const settingsHttp = await loadModule<typeof import("../src/lib/settings-http.mjs")>("../dist/lib/settings-http.mjs");
const store = await loadModule<typeof import("../src/lib/store.mjs")>("../dist/lib/store.mjs");
const gitProcess = await loadModule<typeof import("../src/lib/git-process.mjs")>("../dist/lib/git-process.mjs");
const imageFormat = await loadModule<typeof import("../src/lib/image-format.mjs")>("../dist/lib/image-format.mjs");
const contracts = await loadModule<typeof import("../src/web/contracts.mjs")>("../dist/web/contracts.mjs");
const settingsApi = await loadModule<typeof import("../src/web/settings-api.mjs")>("../dist/web/settings-api.mjs");
const reviewCommands = await loadModule<typeof import("../src/web/review-commands.mjs")>("../dist/web/review-commands.mjs");
const agentReviewsViewModule = await loadModule<typeof import("../src/web/agent-reviews-view.mjs")>("../dist/web/agent-reviews-view.mjs");
const agentRunViewModule = await loadModule<typeof import("../src/web/agent-run-view.mjs")>("../dist/web/agent-run-view.mjs");
const agentRunModelsModule = await loadModule<typeof import("../src/web/agent-run-models.mjs")>("../dist/web/agent-run-models.mjs");
const markdownInlineModule = await loadModule<typeof import("../src/web/markdown-inline.mjs")>("../dist/web/markdown-inline.mjs");
const threadViewModule = await loadModule<typeof import("../src/web/thread-view.mjs")>("../dist/web/thread-view.mjs");
const fileStatsViewModule = await loadModule<typeof import("../src/web/file-stats-view.mjs")>("../dist/web/file-stats-view.mjs");
const overviewViewModule = await loadModule<typeof import("../src/web/overview-view.mjs")>("../dist/web/overview-view.mjs");
const imageDiffViewModule = await loadModule<typeof import("../src/web/image-diff-view.mjs")>("../dist/web/image-diff-view.mjs");
const fileTreeViewModule = await loadModule<typeof import("../src/web/file-tree-view.mjs")>("../dist/web/file-tree-view.mjs");
const completionGuidance = await loadModule<typeof import("../src/lib/completion-guidance.mjs")>("../dist/lib/completion-guidance.mjs");
const reviewWatcher = await loadModule<typeof import("../src/lib/review-watcher.mjs")>("../dist/lib/review-watcher.mjs");
const revealFileModule = await loadModule<typeof import("../src/lib/reveal-file.mjs")>("../dist/lib/reveal-file.mjs");
const sessionUsageModule = await loadModule<typeof import("../src/lib/session-usage.mjs")>("../dist/lib/session-usage.mjs");

export const relocate = anchors.relocate;
export const { AgentReview, FUSION_REVIEWER, SUGGESTED_REVIEWERS, renderPinnedDiff } = agentReview;
export const { FindingOutcome } = findingOutcome;
export const { createHostSession } = hostSession;
export const { readSessionActivity, readSessionStopped, readSessionUsage, sessionEventsFile } = sessionUsageModule;
export const { Delivery } = delivery;
export const { parseUnifiedDiff, synthesizeAddedFile, hunkAnchorRange, selectedLines, hunkExcerpt } = diff;
export const git = gitModule;
export const { runGit, captureSnapshot, readWorkingFile, safeJoin } = gitModule;
export const { inferRuleDestination, previewRepositoryRuleDestination, saveRepositoryRule } = learnedRules;
export const { readGitBlobPrefixes } = gitProcess;
export const { diffImageType, isSvg, SVG_PROLOG_BYTES } = imageFormat;
export const { buildCommentPrompt, buildBatchPrompt, marker } = prompt;
export const { findPullRequest } = pullRequest;
export const { ReviewService, computeReviewId, scopeOf } = reviewService;
export const { ReviewSkills } = reviewSkillsModule;
export const { startReviewServer } = server;
export const { loadWebAssets } = webAssets;
export const { SettingsService, DEFAULT_DELIVERY, DELIVERY_MODES, resolveDelivery, normalizeRemoteUrl, pathKey, repoIdentity, selectInstructionMapping } = settings;
export const { settingsActions } = settingsActionsModule;
export const { SettingsHttp } = settingsHttp;
export const { Store, migrateLegacyDataRoot, defaultDataRoot } = store;
export const { agentReviewDefaults, commentConcurrencyLimit, isCriticality, isLineEstimate, isTriageMode, TRIAGE_MODES, repoSettings, reviewOptions, settingsDocument, settingsPatch } = contracts;
export const { createSettingsApi } = settingsApi;
export const { REVIEW_COMMANDS, reviewCommandSuggestions, parseReviewCommand } = reviewCommands;
export const { agentReviewsView, FINDING_SEVERITIES, findingApproval, isActiveAgentRun } = agentReviewsViewModule;
export const { agentRunView, CRITICALITY_LABELS, FIX_POLICY_LABELS, isAgentRunFilter } = agentRunViewModule;
export const { agentRunModelsHtml, setAgentRunModel } = agentRunModelsModule;
export const { markdownLead } = markdownInlineModule;
export const { fileTreeView, emptyFilters } = fileTreeViewModule;
export const {
    categoryLabel, discussionCountView, lessonStatus, lessonStatusTitle, lineLabel, locationLabel,
    sidebarCounts, sumDiscussionCounts, threadView,
} = threadViewModule;
export const { overviewViewModel } = overviewViewModule;

// The renderer VM resolves each app.js import by its module specifier, so a wrong-module import fails here as in the browser.
export const rendererModuleExports: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    "./settings-api.mjs": settingsApi,
    "./contracts.mjs": contracts,
    "./review-commands.mjs": reviewCommands,
    "./agent-reviews-view.mjs": agentReviewsViewModule,
    "./agent-run-view.mjs": agentRunViewModule,
    "./agent-run-models.mjs": agentRunModelsModule,
    "./markdown-inline.mjs": markdownInlineModule,
    "./thread-view.mjs": threadViewModule,
    "./file-stats-view.mjs": fileStatsViewModule,
    "./overview-view.mjs": overviewViewModule,
    "./image-diff-view.mjs": imageDiffViewModule,
    "./file-tree-view.mjs": fileTreeViewModule,
};
export const { completionHooks, COMPLETION_REVIEW_GUIDANCE } = completionGuidance;
export const { ReviewWatcher } = reviewWatcher;
export const { resolveRevealTarget, revealInFileManager } = revealFileModule;

export async function loadExtension(): Promise<void> {
    const extensionUrl = new URL("../dist/extension.mjs", import.meta.url).href;
    await import(extensionUrl);
}
