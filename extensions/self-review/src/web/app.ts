// Self review canvas client: renders the diff, inline threads, and composers; talks to the
// per-instance loopback server with the token from the URL.
import { createSettingsApi } from "./settings-api.mjs";
import { COMMENT_CONCURRENCIES, commentConcurrencyLimit, DEFAULT_COMMENT_CONCURRENCY, isCriticality, isLineEstimate, isTriageMode, TRIAGE_MODES } from "./contracts.mjs";
import { REVIEW_COMMANDS, reviewCommandSuggestions } from "./review-commands.mjs";
import { agentReviewsView, FINDING_SEVERITIES, findingApproval, isActiveAgentRun } from "./agent-reviews-view.mjs";
import { agentRunView, CRITICALITY_LABELS, FIX_POLICY_LABELS, isAgentRunFilter } from "./agent-run-view.mjs";
import { agentRunModelsHtml, setAgentRunModel } from "./agent-run-models.mjs";
import { fileStatView, type FileStats } from "./file-stats-view.mjs";
import { overviewViewModel } from "./overview-view.mjs";
import { IMAGE_SIDE_LABELS, imageFailureView, type ImageEntry } from "./image-diff-view.mjs";
import { comparisonView, emptyFilters, fileTreeView, isFileHistory, isHeadPaths, lastCompletedReview } from "./file-tree-view.mjs";
import {
    categoryLabel, discussionCountView, lessonStatus, lessonStatusTitle, lineDraftRows, lineLabel, locationLabel as locLabel,
    navigationCounts, sidebarCounts, sumDiscussionCounts, threadView,
} from "./thread-view.mjs";
import { closingCodeRun, closingInlineDelimiter, MD_RENDER_DESTINATION, MD_RENDER_TOKENS } from "./markdown-inline.mjs";
import type { DeliveryNoticeView, DiscussionCounts, MessageView, ThreadView, ThreadViewContext } from "./thread-view.mjs";
import type { AgentRunDetail, AgentRunState, RunFinding } from "./agent-run-view.mjs";
import type { AgentCommentsView, AgentReviewsView, ModelProposal } from "./agent-reviews-view.mjs";
import type { FileHistory, InstructionMapping, PullRequestInfo, PullRequestStatus, ReviewCompletion, ReviewScope, TriageMode } from "../../types/contracts.js";
import type {
    AgentReviewResult, AgentReviewRun, ConsensusVote, DiffSide, FindingEvidence, FindingMetadata, Lesson, Review, ReviewAnchor, ReviewGit,
    ReviewLocation, ReviewMessage, ReviewRevision, ReviewThread, ReviewerUsage, SessionUsage, ThreadKind, ThreadStatus,
} from "../../types/review.js";

type View =
    | { type: "overview"; linkedThreadId?: string }
    | { type: "lessons" | "agent-comments" | "history" }
    | { type: "file" | "folder"; path: string; linkedThreadId?: string };
type Language = keyof typeof SOURCE_KEYWORDS | "css" | "xml" | "json" | "yaml" | "markdown";
type LexicalState = {
    comment?: string | null;
    rustCommentDepth?: number;
    string?: { end: string; mode: "raw" | "escaped" | "lineStart" | "powershell" };
    shellParens?: ("substitution" | "group")[];
    tag?: boolean;
    fence?: { marker: string; language: Language | null; lexical: LexicalState } | null;
};
type DiffRow = {
    t: "add" | "del" | "ctx";
    o?: number | null;
    n?: number | null;
    s: string;
    noNewlineAtEnd?: boolean;
};
type DiffHunk = {
    oldStart?: number;
    oldLines?: number;
    newStart?: number;
    newLines?: number;
    header?: string;
    rows: DiffRow[];
    gap?: boolean;
};
type DiffFile = FileStats & {
    path: string;
    oldPath?: string | null;
    imageSides?: Partial<Record<DiffSide, string>>;
    untracked?: boolean;
    oldMode?: string | null;
    newMode?: string | null;
    typeChanged?: boolean;
    hunks: DiffHunk[];
    full?: boolean;
};
type Snapshot = { revisionId: string; baseCommit?: string | null; files: DiffFile[] };
type ImageMode = "2-up" | "swipe" | "onion";
type ImageView = { mode: ImageMode; split: number; opacity: number };
type PullRequest = PullRequestInfo;
type HistoryDiff = { status: "loading" } | { status: "ready"; snapshot: Snapshot } | { status: "failed"; error: string };
type ExtensionVersion = { version: string; buildId: string; builtAt?: string };
type SkillCatalog = {
    selected: string[];
    skills: Array<{
        name: string;
        title: string;
        role: string;
        summary: string;
        upstream: { repository: string; release: string; path: string; fileCommit: string };
        license: { spdx: string };
        attribution?: string | null;
    }>;
};
type StateResponse = {
    review: Review;
    refresh?: { status: "idle" | "refreshing" } | { status: "error"; error: string };
    session?: { busy: boolean | null };
    pullRequest: PullRequest | null;
    pullRequestStatus: PullRequestStatus | null;
    agentReviewAvailable: boolean;
    reviewSkillsAvailable: boolean;
    agentReviewSuggestedModels: string[];
    extensionVersion?: ExtensionVersion;
    settingsPayload: unknown;
};
type RawStateResponse = Omit<StateResponse, "pullRequest" | "pullRequestStatus" | "agentReviewAvailable" | "reviewSkillsAvailable" | "agentReviewSuggestedModels" | "settingsPayload"> & {
    pullRequest?: Partial<PullRequest> & { number: number; url: string } | null;
    pullRequestStatus?: PullRequestStatus | null;
    agentReviewAvailable?: boolean;
    reviewSkillsAvailable?: boolean;
    agentReviewSuggestedModels?: string[];
};
type ContentEntry =
    | { status: "loading" }
    | { status: "ready"; full: DiffFile }
    | { status: "unavailable"; reason?: string };
type PendingComment = { clientRequestId: string; sending?: boolean; error?: string | null };
type Selection = { path: string; hunk: number; anchor: number; from: number; to: number; full: boolean };
type RowPosition = { path: string; h: number; i: number; full: boolean };
type ConfigureDialog = {
    type: "configure";
    opener: "configure" | "configure-parallelism";
    autoSaveLearnedRules: boolean;
    delivery: DeliveryMode;
    commentConcurrency: number;
    originalInstructionMappings: InstructionMapping[];
    instructionMappings: InstructionMapping[];
    saving: boolean;
    error: string;
};
type DestinationFormDraft = {
    signature: string;
    edited: boolean;
    pathPrefix: string;
    instructionRoot: string;
    splitLanguageSpecific: boolean;
    destinationKind: "general" | "language";
    language: string;
    applyTo: string;
    detailsOpen: boolean;
    expectedMappings: string;
};
type AgentReviewDialog = {
    type: "agent-review";
    reviewId: string;
    revisionId: string | null;
    scope: string;
    models: string;
    focus: "review" | "simplify" | "both";
    intent: string;
    saving: boolean;
    skillNames?: string[];
    skillCatalog: SkillCatalog | null;
    skillsLoading: boolean;
    skillsError: string;
    saveSkillDefaults: boolean;
    tab: "general" | "skills";
    saveDefaults: boolean;
    skipDialog: boolean;
    triageMode: TriageMode;
    transport: "sessions" | "background";
    keepSessions: boolean;
    opener: string;
    settingsOnly: boolean;
    error: string;
};
type Dialog = ConfigureDialog | AgentReviewDialog;
type FileTreeNode = { name: string; path: string; dirs: Map<string, FileTreeNode>; files: DiffFile[]; children: FileTreeNode[] };
type State = {
    review: Review | null;
    snapshot: Snapshot | null;
    pullRequest: PullRequest | null;
    pullRequestStatus: PullRequestStatus | null;
    // Threads a merged pull request moved to history; kept out of review.threads so nothing counts them as active.
    archived: ReviewThread[];
    // Delivered diffs keyed by revision, loaded when Review history opens.
    historyDiffs: Map<string, HistoryDiff>;
    historySelection: Set<string>;
    followingUp: boolean;
    busy: boolean | null;
    connection: "connecting" | "open" | "lost";
    view: View;
    selection: Selection | null;
    dragging: boolean;
    pendingJump: string | null;
    open: Set<string>;
    pending: Map<string, PendingComment>;
    expanded: Set<string>;
    collapsedThreads: Set<string>;
    showResolved: boolean;
    collapsedDirs: Set<string> | null;
    fileFold: Map<string, boolean>;
    content: Map<string, ContentEntry>;
    // Diff images keyed by imageKey, kept across revisions that show the same bytes at the same path and side.
    images: Map<string, ImageEntry>;
    imageViews: Map<string, ImageView>;
    settings: import("../../types/contracts.js").RepoSettings | null;
    extensionVersion?: ExtensionVersion;
    dialog: Dialog | null;
    switching: boolean;
    submitting: boolean;
    agentReviewAvailable: boolean;
    agentReviewSettings: import("../../types/contracts.js").AgentReviewDefaults | null;
    agentReviewSettingsAvailable: boolean;
    agentReviewSettingsError: string;
    agentReviewSuggestedModels: string[];
    startingReview: boolean;
    reviewSkillsAvailable: boolean;
    skillOverrides: Map<string, string[]>;
    approving: Set<string>;
    // Thread ID to the status being saved for it.
    statusUpdates: Map<string, ThreadStatus>;
    usefulnessUpdates: Set<string>;
    agentActivityOpen: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function onRefreshProgress(event: MessageEvent<string>): void {
    const payload: unknown = JSON.parse(event.data);
    if (!isRefreshStatus(payload)) throw new Error("Invalid refresh progress event.");
    serverRefresh = payload;
    if (serverRefresh?.status !== "refreshing") refreshError = "";
    renderLoadStatus();
}

function isView(value: unknown): value is View {
    if (!isRecord(value)) return false;
    if (value.linkedThreadId !== undefined && typeof value.linkedThreadId !== "string") return false;
    if (value.type === "overview") return true;
    if (value.type === "lessons" || value.type === "agent-comments" || value.type === "history") return true;
    return (value.type === "file" || value.type === "folder") && typeof value.path === "string";
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isOptionalString(value: unknown): boolean {
    return value === undefined || value === null || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isDiffRow(value: unknown): value is DiffRow {
    return isRecord(value)
        && (value.t === "add" || value.t === "del" || value.t === "ctx")
        && (value.o === undefined || value.o === null || typeof value.o === "number")
        && (value.n === undefined || value.n === null || typeof value.n === "number")
        && typeof value.s === "string"
        && (value.noNewlineAtEnd === undefined || typeof value.noNewlineAtEnd === "boolean");
}

function isDiffHunk(value: unknown): value is DiffHunk {
    return isRecord(value)
        && typeof value.oldStart === "number" && typeof value.oldLines === "number"
        && typeof value.newStart === "number" && typeof value.newLines === "number"
        && typeof value.header === "string"
        && Array.isArray(value.rows) && value.rows.every(isDiffRow)
        && (value.gap === undefined || typeof value.gap === "boolean");
}

function isDiffFile(value: unknown): value is DiffFile {
    return isRecord(value)
        && typeof value.path === "string"
        && isOptionalString(value.oldPath)
        && (value.status === "modified" || value.status === "added" || value.status === "deleted" || value.status === "renamed")
        && typeof value.additions === "number" && typeof value.deletions === "number"
        && typeof value.binary === "boolean" && isOptionalString(value.note)
        && (value.imageSides === undefined || (isRecord(value.imageSides)
            && isOptionalString(value.imageSides.old) && isOptionalString(value.imageSides.new)))
        && (value.untracked === undefined || typeof value.untracked === "boolean")
        && isOptionalString(value.oldMode) && isOptionalString(value.newMode)
        && (value.typeChanged === undefined || typeof value.typeChanged === "boolean")
        && Array.isArray(value.hunks) && value.hunks.every(isDiffHunk)
        && (value.full === undefined || typeof value.full === "boolean");
}

function isRevision(value: unknown): value is ReviewRevision {
    return isRecord(value)
        && typeof value.revisionId === "string" && typeof value.createdAt === "string"
        && typeof value.files === "number" && typeof value.additions === "number"
        && typeof value.deletions === "number";
}

function isLocation(value: unknown): value is ReviewLocation {
    return isRecord(value) && typeof value.path === "string"
        && (value.side === undefined || value.side === "old" || value.side === "new")
        && (value.startLine === undefined || typeof value.startLine === "number")
        && (value.endLine === undefined || typeof value.endLine === "number")
        && (value.state === undefined || typeof value.state === "string");
}

function isAnchor(value: unknown): value is ReviewAnchor {
    return isRecord(value) && typeof value.revisionId === "string"
        && (value.selectedLines === undefined || isStringArray(value.selectedLines))
        && isLocation(value);
}

function isMessage(value: unknown): value is ReviewMessage {
    if (!isRecord(value) || typeof value.messageId !== "string"
        || (value.author !== "user" && value.author !== "agent")
        || typeof value.body !== "string" || typeof value.createdAt !== "string"
        || (value.imageIds !== undefined && !isStringArray(value.imageIds))
        || !isOptionalString(value.outcome) || !isOptionalString(value.verification)
        || (value.lessonIds !== undefined && (!Array.isArray(value.lessonIds) || !value.lessonIds.every((id) => typeof id === "string")))) {
        return false;
    }
    if (value.delivery == null) return true;
    return isRecord(value.delivery)
        && ["draft", "saving", "queued", "processing", "replied", "no-reply", "failed"].includes(String(value.delivery.state))
        && isOptionalString(value.delivery.queuedAt) && isOptionalString(value.delivery.error);
}

function isFinding(value: unknown): value is FindingMetadata {
    if (!isRecord(value) || typeof value.model !== "string" || typeof value.category !== "string"
        || typeof value.assessment !== "string" || typeof value.severity !== "string"
        || (value.criticality !== undefined && !isCriticality(value.criticality))
        || (value.lineEstimate !== undefined && !isLineEstimate(value.lineEstimate))
        || typeof value.revisionId !== "string" || typeof value.runId !== "string"
        || !isOptionalString(value.approvalMessageId)
        || (value.usefulness !== undefined && value.usefulness !== "useful" && value.usefulness !== "not-useful")) return false;
    if (value.contributions !== undefined && (!Array.isArray(value.contributions) || !value.contributions.every((item) =>
        isRecord(item) && typeof item.model === "string" && typeof item.body === "string" && isRecord(item.evidence)
        && isOptionalString(item.evidence.source) && isOptionalString(item.evidence.baseline) && isOptionalString(item.evidence.validation)
        && isOptionalString(item.kind) && isOptionalString(item.category) && isOptionalString(item.assessment) && isOptionalString(item.severity)
        && (item.anchor === undefined || item.anchor === null || isAnchor(item.anchor))
        && (item.lineEstimate === undefined || isLineEstimate(item.lineEstimate))))) return false;
    if (value.votes !== undefined && (!Array.isArray(value.votes) || !value.votes.every((vote) =>
        isRecord(vote) && typeof vote.model === "string" && ["agree", "disagree", "uncertain"].includes(String(vote.decision))
        && isOptionalString(vote.severity)
        && (vote.criticality == null || isCriticality(vote.criticality))
        && typeof vote.discussion === "string" && typeof vote.rationale === "string"))) return false;
    if (value.triage !== undefined && (!isRecord(value.triage) || !["fix", "skip", "ask"].includes(String(value.triage.decision))
        || typeof value.triage.reason !== "string")) return false;
    if (value.evidence === undefined || value.evidence === null) return true;
    return isRecord(value.evidence) && isOptionalString(value.evidence.source)
        && isOptionalString(value.evidence.baseline) && isOptionalString(value.evidence.validation);
}

function isThread(value: unknown): value is ReviewThread {
    if (!isRecord(value) || typeof value.threadId !== "string"
        || !["overview", "file", "change", "line"].includes(String(value.kind))
        || !["active", "resolved", "wontfix", "closed"].includes(String(value.status))
        || !Array.isArray(value.messages) || !value.messages.every(isMessage)
        || (value.location !== undefined && value.location !== null && !isLocation(value.location))
        || (value.followUpOf !== undefined && typeof value.followUpOf !== "string")) return false;
    if (value.anchor !== undefined && value.anchor !== null) {
        if (!isAnchor(value.anchor)) return false;
    }
    return value.agentReview === undefined || value.agentReview === null || isFinding(value.agentReview);
}

function isLesson(value: unknown): value is Lesson {
    return isRecord(value)
        && typeof value.lessonId === "string" && typeof value.scope === "string"
        && (value.inferredMapping === undefined || (isRecord(value.inferredMapping)
            && typeof value.inferredMapping.pathPrefix === "string" && typeof value.inferredMapping.instructionRoot === "string"))
        && (value.sourceMessageId === undefined || typeof value.sourceMessageId === "string")
        && (value.status === undefined || typeof value.status === "string")
        && typeof value.rule === "string" && isOptionalString(value.savedTo)
        && typeof value.threadId === "string" && typeof value.createdAt === "string";
}

function isReviewerUsage(usage: unknown): usage is ReviewerUsage {
    return isRecord(usage) && ["complete", "partial", "unavailable"].includes(String(usage.status))
        && (usage.totalNanoAiu === undefined || (typeof usage.totalNanoAiu === "number" && Number.isFinite(usage.totalNanoAiu) && usage.totalNanoAiu >= 0));
}

function isAgentReviewRun(value: unknown): value is AgentReviewRun {
    if (!isRecord(value) || typeof value.runId !== "string" || typeof value.state !== "string"
        || typeof value.focus !== "string" || typeof value.revisionId !== "string"
        || !Array.isArray(value.models) || !value.models.every((model) => typeof model === "string")
        || !Array.isArray(value.results) || !isOptionalString(value.intent) || !isOptionalString(value.error)
        || !isOptionalString(value.createdAt) || !isOptionalString(value.finishedAt)) return false;
    if (value.skills !== undefined && (!Array.isArray(value.skills) || !value.skills.every((skill) =>
        isRecord(skill) && typeof skill.name === "string" && isOptionalString(skill.release)))) return false;
    if (value.protocol !== undefined && value.protocol !== "consensus-v1") return false;
    if (value.requiresCriticalityVote !== undefined && value.requiresCriticalityVote !== true) return false;
    if (value.unifiedSimplification !== undefined && value.unifiedSimplification !== true) return false;
    if (value.triage !== undefined && (!isRecord(value.triage) || !["requested", "discussing", "completed", "failed"].includes(String(value.triage.state))
        || !isOptionalString(value.triage.childSessionId) || !isOptionalString(value.triage.error))) return false;
    if (value.consensus !== undefined && (!Array.isArray(value.consensus) || !value.consensus.every((group) =>
        isRecord(group) && (group.kind === "finding" || group.kind === "ponytail")
        && Array.isArray(group.sources) && group.sources.every((source) => isRecord(source)
            && typeof source.model === "string" && Number.isSafeInteger(source.index))
        && Array.isArray(group.votes) && group.votes.every((vote) => isRecord(vote)
            && typeof vote.model === "string" && ["agree", "disagree", "uncertain"].includes(String(vote.decision))
            && isOptionalString(vote.severity)
            && (vote.criticality == null || isCriticality(vote.criticality))
            && typeof vote.discussion === "string" && typeof vote.rationale === "string")))) return false;
    if (value.reviewerUsage !== undefined && (!isRecord(value.reviewerUsage) || !Object.values(value.reviewerUsage).every(isReviewerUsage))) return false;
    if (value.transport !== undefined && value.transport !== "sessions" && value.transport !== "background") return false;
    if (value.keepSessions !== undefined && typeof value.keepSessions !== "boolean") return false;
    if (value.sessions !== undefined && (!isRecord(value.sessions) || !isOptionalString(value.sessions.root) || !isOptionalString(value.sessions.consensus)
        || !isRecord(value.sessions.reviewers) || !Object.values(value.sessions.reviewers).every((id) => typeof id === "string"))) return false;
    if (value.sessionUsage !== undefined && (!isRecord(value.sessionUsage) || !Object.values(value.sessionUsage).every((usage) =>
        isRecord(usage) && ["root", "reviewer", "consensus"].includes(String(usage.role)) && isOptionalString(usage.model)
        && (usage.requestMs === undefined || (Array.isArray(usage.requestMs) && usage.requestMs.every((ms: unknown) => typeof ms === "number" && Number.isFinite(ms) && ms >= 0)))
        && isReviewerUsage(usage)))) return false;
    if (value.launches !== undefined && (!isRecord(value.launches) || !Object.values(value.launches).every((launch) =>
        isRecord(launch) && typeof launch.startedAt === "string" && (launch.pending === undefined || typeof launch.pending === "boolean")))) return false;
    return value.results.every((result) => {
        if (!isRecord(result) || typeof result.model !== "string" || !Array.isArray(result.threadIds)
            || !result.threadIds.every((id) => typeof id === "string")
            || (result.candidates !== undefined && !Array.isArray(result.candidates))
            || !isOptionalString(result.error) || !isOptionalString(result.summary)
            || !isOptionalString(result.state) || !isOptionalString(result.finishedAt)) return false;
        if (result.ponytail === undefined || result.ponytail === null) return true;
        return isRecord(result.ponytail) && typeof result.ponytail.status === "string"
            && typeof result.ponytail.summary === "string" && Array.isArray(result.ponytail.benefits)
            && result.ponytail.benefits.every((benefit) => isRecord(benefit)
                && typeof benefit.proposal === "string" && typeof benefit.benefit === "string"
                && (benefit.lineEstimate === undefined || isLineEstimate(benefit.lineEstimate))
                && isRecord(benefit.evidence) && typeof benefit.evidence.source === "string"
                && typeof benefit.evidence.baseline === "string" && typeof benefit.evidence.validation === "string");
    });
}

function isGitStatus(value: unknown): value is ReviewGit {
    if (!isRecord(value) || !isOptionalString(value.headCommit) || !isOptionalString(value.baseCommit) || !isHeadPaths(value.headPaths)
        || !isOptionalString(value.branch) || (value.uncommittedFiles !== undefined && typeof value.uncommittedFiles !== "number")) return false;
    if (value.delivered !== undefined && value.delivered !== null && (!isRecord(value.delivered)
        || typeof value.delivered.pullRequestNumber !== "number"
        || !["separated", "in-base", "unavailable", "not-in-branch"].includes(String(value.delivered.separation)))) return false;
    return value.upstream === undefined || value.upstream === null
        || (isRecord(value.upstream) && (value.upstream.ahead === null || typeof value.upstream.ahead === "number")
            && (value.upstream.behind === null || typeof value.upstream.behind === "number")
            && typeof value.upstream.name === "string");
}

function isDescription(value: unknown): value is NonNullable<Review["description"]> {
    return isRecord(value) && typeof value.version === "number"
        && (value.revisionId === null || typeof value.revisionId === "string") && typeof value.body === "string";
}

function isPullRequest(value: unknown): value is RawStateResponse["pullRequest"] & object {
    return isRecord(value) && typeof value.number === "number" && Number.isSafeInteger(value.number) && typeof value.url === "string"
        && (value.state === undefined || value.state === "open" || value.state === "merged" || value.state === "closed")
        && isOptionalString(value.baseRefName) && isOptionalString(value.headRefOid) && isOptionalString(value.mergedAt)
        && isOptionalString(value.closedAt) && isOptionalString(value.mergeCommitOid);
}

// Older providers reported only an open pull request's number and URL.
function parsePullRequest(value: NonNullable<RawStateResponse["pullRequest"]>): PullRequest {
    return {
        number: value.number,
        url: value.url,
        state: value.state ?? "open",
        baseRefName: value.baseRefName ?? null,
        headRefOid: value.headRefOid ?? null,
        mergedAt: value.mergedAt ?? null,
        closedAt: value.closedAt ?? null,
        mergeCommitOid: value.mergeCommitOid ?? null,
    };
}

function isPullRequestStatus(value: unknown): value is PullRequestStatus {
    return isRecord(value) && isOptionalString(value.checkedAt) && isOptionalString(value.error)
        && (value.commitsAfterHead === null || value.commitsAfterHead === undefined || typeof value.commitsAfterHead === "number");
}

function isCompletion(value: unknown): value is ReviewCompletion {
    return isRecord(value) && isPullRequest(value.pullRequest) && typeof value.completedAt === "string"
        && isStringArray(value.archivedThreadIds) && isOptionalString(value.deliveredRevisionId);
}

function isReview(value: unknown): value is Review {
    return isRecord(value)
        && typeof value.reviewId === "string"
        && typeof value.title === "string"
        && typeof value.repoRoot === "string"
        && (value.base === null || typeof value.base === "string")
        && (value.branch === undefined || value.branch === null || typeof value.branch === "string")
        && (value.scope === undefined || value.scope === "all" || value.scope === "pending")
        && (value.currentRevisionId === null || typeof value.currentRevisionId === "string")
        && Array.isArray(value.revisions) && value.revisions.every(isRevision)
        && Array.isArray(value.threads) && value.threads.every(isThread)
        && Array.isArray(value.lessons) && value.lessons.every(isLesson)
        && (value.git === undefined || value.git === null || isGitStatus(value.git))
        && (value.description === undefined || value.description === null || isDescription(value.description))
        && (value.deliveryMode === undefined || value.deliveryMode === null
            || value.deliveryMode === "immediate" || value.deliveryMode === "batch")
        && (value.agentReviews === undefined || (Array.isArray(value.agentReviews) && value.agentReviews.every(isAgentReviewRun)))
        && (value.completions === undefined || (Array.isArray(value.completions) && value.completions.every(isCompletion)));
}

function parseReview(value: unknown): Review {
    if (!isReview(value)) throw new Error("Invalid review state response.");
    return value;
}

function isReviewFocus(value: string | undefined): value is "review" | "simplify" | "both" {
    return value === "review" || value === "simplify" || value === "both";
}

function isThreadStatus(value: string): value is ThreadStatus {
    return value === "active" || value === "resolved" || value === "wontfix" || value === "closed";
}

function isSnapshot(value: unknown): value is Snapshot {
    return isRecord(value) && typeof value.revisionId === "string" && isOptionalString(value.baseCommit)
        && Array.isArray(value.files) && value.files.every(isDiffFile);
}

function parseSnapshot(value: unknown): Snapshot {
    if (!isSnapshot(value)) throw new Error("Invalid snapshot response.");
    return value;
}

function parseContent(value: unknown, file: DiffFile): ContentEntry {
    if (!isRecord(value) || typeof value.available !== "boolean") throw new Error("Invalid content response.");
    if (!value.available) return { status: "unavailable", reason: typeof value.reason === "string" ? value.reason : undefined };
    if (!isStringArray(value.lines)) {
        throw new Error("Invalid full-file content response.");
    }

    return { status: "ready", full: buildFullFile(file, value.lines) };
}

function isRefreshStatus(value: unknown): value is NonNullable<StateResponse["refresh"]> {
    return isRecord(value) && ["idle", "refreshing", "error"].includes(String(value.status))
        && (value.status !== "error" || typeof value.error === "string");
}

function isExtensionVersion(value: unknown): value is ExtensionVersion {
    return isRecord(value) && typeof value.version === "string" && Boolean(value.version.trim())
        && typeof value.buildId === "string" && /^[a-f0-9]{12}$/.test(value.buildId)
        && (value.builtAt === undefined || typeof value.builtAt === "string");
}

function isStateResponse(value: unknown): value is RawStateResponse {
    if (!isRecord(value) || !isReview(value.review)
        || (value.refresh !== undefined && !isRefreshStatus(value.refresh))
        || (value.extensionVersion !== undefined && !isExtensionVersion(value.extensionVersion))
        || (value.session !== undefined && (!isRecord(value.session)
            || (value.session.busy !== null && typeof value.session.busy !== "boolean")))
        || (value.pullRequest !== undefined && value.pullRequest !== null && !isPullRequest(value.pullRequest))
        || (value.pullRequestStatus !== undefined && value.pullRequestStatus !== null && !isPullRequestStatus(value.pullRequestStatus))
        || (value.agentReviewAvailable !== undefined && typeof value.agentReviewAvailable !== "boolean")
        || (value.reviewSkillsAvailable !== undefined && typeof value.reviewSkillsAvailable !== "boolean")
        || (value.agentReviewSuggestedModels !== undefined && !isStringArray(value.agentReviewSuggestedModels))) return false;
    return true;
}

function parseState(value: unknown): StateResponse {
    if (!isStateResponse(value)) throw new Error("Invalid state response.");
    return {
        review: value.review,
        refresh: value.refresh,
        session: value.session === undefined ? undefined : { busy: value.session.busy },
        pullRequest: value.pullRequest == null ? null : parsePullRequest(value.pullRequest),
        pullRequestStatus: value.pullRequestStatus == null ? null : {
            checkedAt: value.pullRequestStatus.checkedAt ?? null,
            error: value.pullRequestStatus.error ?? null,
            commitsAfterHead: value.pullRequestStatus.commitsAfterHead ?? null,
        },
        agentReviewAvailable: value.agentReviewAvailable === true,
        reviewSkillsAvailable: value.reviewSkillsAvailable === true,
        agentReviewSuggestedModels: value.agentReviewSuggestedModels ?? [],
        extensionVersion: value.extensionVersion,
        settingsPayload: value,
    };
}

function isSkill(value: unknown): value is SkillCatalog["skills"][number] {
    return isRecord(value)
        && typeof value.name === "string" && typeof value.title === "string"
        && typeof value.role === "string" && typeof value.summary === "string"
        && isRecord(value.upstream) && typeof value.upstream.repository === "string"
        && typeof value.upstream.release === "string" && typeof value.upstream.path === "string"
        && typeof value.upstream.fileCommit === "string"
        && isRecord(value.license) && typeof value.license.spdx === "string"
        && isOptionalString(value.attribution);
}

function isSkillCatalog(value: unknown): value is SkillCatalog {
    return isRecord(value)
        && Array.isArray(value.selected) && value.selected.every((name) => typeof name === "string")
        && Array.isArray(value.skills) && value.skills.every(isSkill);
}

function parseSkillCatalog(value: unknown): SkillCatalog {
    if (!isSkillCatalog(value)) throw new Error("Invalid review skills response.");
    return value;
}

const TOKEN = new URLSearchParams(location.search).get("t") ?? "";
// The Agent reviews page's selection: which run, filter, model and finding the user picked.
const agentRunState: AgentRunState = { runId: "", filter: "all", model: "", selected: "" };

const state: State = {
    review: null,
    snapshot: null,
    pullRequest: null,
    pullRequestStatus: null,
    archived: [],
    historyDiffs: new Map<string, HistoryDiff>(),
    historySelection: new Set<string>(),
    followingUp: false,
    busy: null,
    connection: "connecting",
    view: { type: "overview" },
    selection: null,
    dragging: false,
    pendingJump: null,
    open: new Set<string>(),
    pending: new Map<string, PendingComment>(),
    expanded: new Set<string>(),
    collapsedThreads: new Set<string>(),
    showResolved: false,
    collapsedDirs: null,
    fileFold: new Map<string, boolean>(),
    content: new Map<string, ContentEntry>(),
    images: new Map<string, ImageEntry>(),
    imageViews: new Map<string, ImageView>(),
    settings: null,
    extensionVersion: undefined,
    dialog: null,
    switching: false,
    submitting: false,
    agentReviewAvailable: false,
    agentReviewSettings: null,
    agentReviewSettingsAvailable: false,
    agentReviewSettingsError: "",
    agentReviewSuggestedModels: [],
    startingReview: false,
    reviewSkillsAvailable: false,
    skillOverrides: new Map(),
    approving: new Set(),
    statusUpdates: new Map(),
    usefulnessUpdates: new Set(),
    agentActivityOpen: false,
};

const FOLDER_VIEW_ROW_BUDGET = 3000;
const settingsApi = createSettingsApi((method, path, body) => api(method, path, body));
const destinationPreviewRequests = new WeakMap<HTMLElement, { key: string; requestId: symbol; promise: Promise<{ savedTo: string; needsConfirmation: boolean } | null> }>();
const destinationFormDrafts = new Map<string, DestinationFormDraft>();

const DELIVERY_MODES = ["immediate", "batch", "ask"] as const;
type DeliveryMode = (typeof DELIVERY_MODES)[number];
const DELIVERY: Record<DeliveryMode, { label: string; pill: string; hint: string }> = {
    immediate: { label: "Send each comment now", pill: "Immediate", hint: "Each comment goes to Copilot as soon as you post it." },
    batch: { label: "Batch into a review", pill: "Batch", hint: "Comments wait as drafts until you submit the review, then Copilot addresses them together in one pass." },
    ask: { label: "Ask for each review", pill: "Ask", hint: "The first time you comment on a review, choose whether to send each comment now or batch them." },
};
const scopeOf = (review: Review | null) => (review?.scope === "pending" ? "pending" : "all");
const scopeLabel = (scope: ReviewScope) => (scope === "pending" ? "uncommitted changes" : "all changes");
const autoSaveLearnedRules = () => state.settings?.autoSaveLearnedRules === true;
const autoSaveLabel = () => `Auto-save learned rules: ${autoSaveLearnedRules() ? "On" : "Off"}`;
const deliveryRepoMode = (): DeliveryMode => {
    const mode = state.settings?.delivery;
    return mode === "batch" || mode === "ask" ? mode : "immediate";
};
// Mirrors the server's resolveDelivery: null while an ask-mode review is undecided. Without settings nothing is held.
function deliveryMode() {
    if (!state.settings) return "immediate";
    const mode = deliveryRepoMode();
    if (mode !== "ask") return mode;
    const chosen = state.review?.deliveryMode;
    return chosen === "immediate" || chosen === "batch" ? chosen : null;
}
const draftMessages = () => (state.review?.threads ?? []).flatMap((t) => t.messages).filter((m) => m.author === "user" && m.delivery?.state === "draft");
// Lessons recorded before statuses existed were saved by definition.
const lessonBadge = (lesson: Lesson) => {
    const status = lessonStatus(lesson);
    return `<span class="badge lesson-${status}" title="${esc(lessonStatusTitle(status))}">${status}</span>`;
};

const $ = (sel: string, root: Document | Element = document): HTMLElement | null => root.querySelector<HTMLElement>(sel);
const requiredElement = (sel: string): HTMLElement => {
    const element = $(sel);
    if (!element) throw new Error(`Missing renderer element: ${sel}`);
    return element;
};

function esc(value: unknown): string {
    const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

const CODE_KEYWORDS = new Set(("abstract as async await base bool boolean break byte case catch char checked class const continue decimal default delegate delete do double else enum event export extends extern false finally fixed float for foreach from function get if implements import in init int interface internal is let lock long namespace new null object operator out override params partial private protected public readonly record ref required return sbyte sealed set short sizeof stackalloc static string struct super switch this throw true try typeof uint ulong unchecked undefined unsafe ushort using var virtual void volatile while with yield").split(" "));
const SOURCE_KEYWORDS = {
    code: CODE_KEYWORDS,
    typescript: new Set([...CODE_KEYWORDS, ..."any asserts bigint constructor declare infer instanceof keyof module never number of satisfies symbol type unique unknown".split(" ")]),
    python: new Set("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(" ")),
    powershell: new Set("begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach function if in param process return switch throw trap try until using while".split(" ")),
    go: new Set("break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var".split(" ")),
    rust: new Set("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while".split(" ")),
    ruby: new Set("alias and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield".split(" ")),
    php: new Set("abstract and array as break case catch class const continue declare default do echo else elseif enum extends false final finally fn for foreach function if implements include instanceof interface namespace new null or private protected public readonly require return static switch throw trait true try use while yield".split(" ")),
    shell: new Set("case do done elif else esac export fi for function if in local return then until while".split(" ")),
    sql: new Set("all alter and as asc begin by case create delete desc distinct drop else end exists false from group having in index inner insert into is join left like limit not null on or order outer right select set table then true union update values view when where with".split(" ")),
};
const highlightedFiles = new WeakMap<DiffFile, string[][]>();

function syntaxLanguage(filePath: string): Language | null {
    const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
    if (["ts", "tsx", "mts", "cts"].includes(ext)) return "typescript";
    if (["cs", "csx", "js", "mjs", "cjs", "jsx", "java", "c", "h", "cc", "hh", "cpp", "hpp", "cxx", "hxx"].includes(ext)) return "code";
    if (["py", "pyi", "pyw"].includes(ext)) return "python";
    if (["ps1", "psm1", "psd1"].includes(ext)) return "powershell";
    if (["sh", "bash", "zsh"].includes(ext)) return "shell";
    if (ext === "rs") return "rust";
    if (ext === "rb") return "ruby";
    if (ext === "go" || ext === "php" || ext === "sql" || ext === "css") return ext;
    if (["xml", "html", "htm", "csproj", "fsproj", "vbproj", "vcxproj", "props", "targets", "config", "svg", "xaml"].includes(ext)) return "xml";
    if (["json", "jsonc"].includes(ext)) return "json";
    if (["yaml", "yml"].includes(ext)) return "yaml";
    if (["md", "markdown", "mdx"].includes(ext)) return "markdown";
    return null;
}

function isEscaped(text: string, index: number, escape: "\\" | "`"): boolean {
    let start = index;
    while (text[start - 1] === escape) start--;
    return (index - start) % 2 !== 0;
}

function shellWordStart(text: string, index: number): boolean {
    return index === 0 || (/[\s;&|()<>]/.test(text[index - 1]) && !isEscaped(text, index - 1, "\\"));
}

function powershellCommentStart(text: string, index: number): boolean {
    if (index === 0) return true;
    if (/[\s;,|&(){}'"]/.test(text[index - 1])) return !isEscaped(text, index - 1, "`");
    // A number or variable in an expression can end immediately before a comment.
    // In a bare argument the same characters (including a literal backtick) stay in the word.
    let start = index;
    while (start > 0 && /[\w$.]/.test(text[start - 1])) start--;
    if (!/^(?:\$\w+|\d+(?:\.\d+)?)$/.test(text.slice(start, index))) return false;
    while (start > 0 && /\s/.test(text[start - 1])) start--;
    return start === 0 || /[=;({,]/.test(text[start - 1]) || /\breturn$/i.test(text.slice(0, start));
}

function powershellStringEnd(text: string, offset: number, quote: string): number {
    for (let i = offset; i < text.length; i++) {
        if (quote === '"' && text[i] === "`") i++;
        else if (text[i] === quote) {
            if (text[i + 1] !== quote) return i;
            i++;
        }
    }
    return -1;
}

function sourceTokens(delimiters: RegExp): RegExp {
    const words = /\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|[A-Za-z_$][\w$]*/;
    return new RegExp(`${delimiters.source}|${words.source}`, `g${delimiters.flags}`);
}

const DEFAULT_TOKENS = sourceTokens(/\/\*|\/\/|#|--|@"(?:""|[^"])*"|\$?"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/);
const POWERSHELL_TOKENS = sourceTokens(/`.|<#|#|@["'][ \t]*$|["']/);
// Backslashes escape unquoted characters and ANSI-C quotes, but are literal inside ordinary single quotes.
const SHELL_TOKENS = sourceTokens(/\\.|[#()]|\$'(?:\\.|[^'\\])*'|'[^']*'|"(?:\\.|[^"\\])*"/);
const GO_TOKENS = sourceTokens(/\/\*|\/\/|`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/);
const PYTHON_TOKENS = sourceTokens(/#|"""|'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/);
// Rust lifetime markers are not opening quotes. Only consume a complete character literal.
const RUST_TOKENS = sourceTokens(/\/\*|\/\/|\b[bc]?r(?<rawHashes>#{0,255})"|"|'(?:[^'\\\r\n\t]|\\(?:[nrt0'"\\]|x[\da-fA-F]{2}|u\{[\da-fA-F][\da-fA-F_]*\}))'/u);

function rustCommentEnd(text: string, offset: number, lexical: LexicalState): number {
    const markers = /\/\*|\*\//g;
    markers.lastIndex = offset;
    let depth = lexical.rustCommentDepth ?? 1;
    for (let marker; (marker = markers.exec(text));) {
        depth += marker[0] === "/*" ? 1 : -1;
        if (depth === 0) {
            lexical.rustCommentDepth = undefined;
            return marker.index;
        }
    }
    lexical.rustCommentDepth = depth;
    return -1;
}

// Lexical highlighting only: escape every source fragment and preserve its exact text.
function highlightLine(text: string, language: Language | null, lexical: LexicalState = {}): string {
    if (!language) return esc(text);
    if (language === "markdown") return highlightMarkdown(text, lexical);
    const keywords = language === "xml" || language === "json" || language === "yaml" || language === "css" ? null : SOURCE_KEYWORDS[language];
    const ignoreCase = language === "powershell" || language === "sql" || language === "php";
    const lineComment = language === "sql" ? "--"
        : language === "xml" || language === "css" ? null
        : language === "python" || language === "ruby" || language === "powershell" || language === "shell" || language === "yaml" ? "#"
        : "//";
    const blockComment = language === "xml" ? "<!--" : language === "powershell" ? "<#" : lineComment === "#" ? null : "/*";
    const out: string[] = [];
    const emit = (value: string, kind?: string | null) => out.push(kind ? `<span class="syn-${kind}">${esc(value)}</span>` : esc(value));
    const tokens = language === "xml"
        ? /<!--|<\/?[\w:.-]+|\/?>|[\w:.-]+(?=\s*=)|"(?:[^"]*)"|'(?:[^']*)'/g
        : language === "css" ? /\/\*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|[.#@]?[\w-]+/g
        : language === "powershell" ? POWERSHELL_TOKENS
        : language === "shell" ? SHELL_TOKENS
        : language === "go" ? GO_TOKENS
        : language === "python" ? PYTHON_TOKENS
        : language === "rust" ? RUST_TOKENS : DEFAULT_TOKENS;
    let cssPosition: "start" | "value" | "selector" = "start";
    let shellSubstitutionEnd = -1;
    let offset = 0;
    while (offset < text.length) {
        const delimiter = lexical.string?.end ?? lexical.comment;
        if (delimiter) {
            let end: number;
            if (lexical.string?.mode === "lineStart") end = text.startsWith(delimiter) ? 0 : -1;
            else if (lexical.string?.mode === "powershell") end = powershellStringEnd(text, offset, delimiter);
            else if (language === "rust" && lexical.comment) end = rustCommentEnd(text, offset, lexical);
            else end = text.indexOf(delimiter, offset);
            while (lexical.string?.mode === "escaped" && end >= 0 && isEscaped(text, end, "\\")) {
                end = text.indexOf(delimiter, end + 1);
            }
            const next = end < 0 ? text.length : end + delimiter.length;
            emit(text.slice(offset, next), lexical.string ? "string" : "comment");
            offset = next;
            if (end < 0) break;
            lexical.string = undefined;
            lexical.comment = null;
            continue;
        }
        tokens.lastIndex = offset;
        const match = tokens.exec(text);
        if (!match) {
            emit(text.slice(offset));
            break;
        }
        emit(text.slice(offset, match.index));
        const token = match[0];
        offset = tokens.lastIndex;
        if (language === "shell" && (token === "(" || token === ")")) {
            // A substitution continues its surrounding word; a subshell ends at an operator.
            if (token === "(") {
                const prefix = match.index - 1;
                const substitution = /[$<>]/.test(text[prefix]) && !isEscaped(text, prefix, "\\");
                (lexical.shellParens ??= []).push(substitution ? "substitution" : "group");
            } else if (lexical.shellParens?.pop() === "substitution") {
                shellSubstitutionEnd = offset;
            }
            emit(token);
            continue;
        }
        if (language === "powershell" && (token.startsWith("`")
            || ((token === "#" || token === "<#") && !powershellCommentStart(text, match.index)))) {
            emit(token);
            continue;
        }
        if (token === lineComment || (language === "php" && token === "#" && text[offset] !== "[")) {
            // Keep embedded hashes such as shell's $# and YAML URL fragments in the source token stream.
            if ((language === "shell" && (match.index === shellSubstitutionEnd || !shellWordStart(text, match.index)))
                || (language === "yaml" && match.index > 0 && !/\s/.test(text[match.index - 1]))) {
                emit(token);
                continue;
            }
            emit(text.slice(match.index), "comment");
            break;
        }
        if (language === "powershell" && (token === '"' || token === "'")) {
            const end = powershellStringEnd(text, offset, token);
            if (end < 0) lexical.string = { end: token, mode: "powershell" };
            offset = end < 0 ? text.length : end + 1;
            emit(text.slice(match.index, offset), "string");
        } else if (language === "powershell" && token.startsWith("@")) {
            lexical.string = { end: token[1] + "@", mode: "lineStart" };
            emit(token, "string");
        } else if (match.groups?.rawHashes !== undefined) {
            lexical.string = { end: '"' + match.groups.rawHashes, mode: "raw" };
            emit(token, "string");
        } else if ((language === "go" && token === "`") || (language === "rust" && token === '"')
            || (language === "python" && (token === '"""' || token === "'''"))) {
            lexical.string = { end: token, mode: language === "go" ? "raw" : "escaped" };
            emit(token, "string");
        } else if (token === blockComment) {
            lexical.comment = token === "<!--" ? "-->" : token === "<#" ? "#>" : "*/";
            emit(token, "comment");
        } else if (language === "xml") {
            if (token.startsWith("<")) lexical.tag = true;
            const kind = token.startsWith("<") || /^\/?>$/.test(token) ? "keyword"
                : /^["']/.test(token) ? "string" : lexical.tag ? "property" : null;
            emit(token, kind);
            if (/\/?>$/.test(token)) lexical.tag = false;
        } else if (/^(?:@|\$)?["'`]/.test(token)) {
            emit(token, language === "json" && /^\s*:/.test(text.slice(offset)) ? "property" : "string");
        } else if (language === "css") {
            // A colon alone is ambiguous: a pseudo-class can look like a property.
            if (/^[{};]$/.test(token)) {
                cssPosition = "start";
                emit(token);
            } else if (cssPosition === "value") {
                emit(token, /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$|\d)/i.test(token) ? "number" : null);
            } else if (cssPosition === "start" && /^[-\w]/.test(token) && /^\s*:[^{};]*[;}]/.test(text.slice(offset))) {
                cssPosition = "value";
                emit(token, "property");
            } else {
                cssPosition = "selector";
                emit(token, /^[.#@]/.test(token) ? "keyword" : null);
            }
        } else if (/^\d/.test(token)) {
            emit(token, "number");
        } else {
            const kind = (keywords ? keywords.has(ignoreCase ? token.toLowerCase() : token) : /^(true|false|null)$/.test(token)) ? "keyword"
                : language === "yaml" && /^\s*:/.test(text.slice(offset)) ? "property"
                : keywords && !ignoreCase && /^[A-Z]/.test(token) ? "type" : null;
            emit(token, kind);
        }
    }
    return out.join("");
}

const MD_FENCE_ALIASES: Record<string, string> = {
    javascript: "js", typescript: "ts", csharp: "cs", "c#": "cs", "c++": "cpp", markdown: "md",
    python: "py", powershell: "ps1", pwsh: "ps1", rust: "rs", ruby: "rb", shell: "sh",
};
const MD_INLINE = /\\[!-\/:-@[-`{-~]|`+|<!--|!?\[|<(?:https?:\/\/|mailto:)[^<>\s]+>|(?<![\w/])https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]]|<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>|\*\*|__|~~|[*_|]/g;
const MD_LINK = /!?\[((?:\\.|[^\\\]\n])*)\](?:\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)((?:\s+(?:"[^"]*"|'[^']*'))?\s*)\)|\[([^\]\n]*)\])/y;
const MD_STYLES: Record<string, string> = { "**": "strong", __: "strong", "*": "em", _: "em", "~~": "del" };
const mdToken = (value: string | undefined, cls: string): string => (value ? `<span class="${cls}">${esc(value)}</span>` : "");
const mdBlock = (html: string): string => `<span class="md-block">${html}</span>`;

function fenceLanguage(info: string): Language | null {
    const name = info.trim().split(/[\s{,]/)[0]?.toLowerCase() ?? "";
    return name ? syntaxLanguage(`fence.${MD_FENCE_ALIASES[name] ?? name}`) : null;
}

// Markdown stays source text: markers are dimmed, never removed, so selections and anchors match the file.
function highlightMarkdown(text: string, lexical: LexicalState): string {
    const fence = lexical.fence;
    if (fence) {
        const close = text.match(/^(\s*)(`{3,}|~{3,})(\s*)$/);
        if (close && close[2][0] === fence.marker[0] && close[2].length >= fence.marker.length) {
            lexical.fence = null;
            return mdBlock(esc(close[1]) + mdToken(close[2], "md-mark") + esc(close[3]));
        }
        return mdBlock(fence.language ? highlightLine(text, fence.language, fence.lexical) : esc(text));
    }
    if (lexical.comment) {
        const end = text.indexOf("-->");
        if (end < 0) return mdToken(text, "syn-comment");
        lexical.comment = null;
        return mdToken(text.slice(0, end + 3), "syn-comment") + mdInline(text.slice(end + 3), lexical);
    }
    const open = text.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (open && !(open[2][0] === "`" && open[3].includes("`"))) {
        lexical.fence = { marker: open[2], language: fenceLanguage(open[3]), lexical: {} };
        return mdBlock(esc(open[1]) + mdToken(open[2], "md-mark") + mdToken(open[3], "md-lang"));
    }
    if (/^ {0,3}(?:([-*_])(?:[ \t]*\1){2,}|=+)[ \t]*$/.test(text)) return mdToken(text, "md-mark");
    const heading = text.match(/^( {0,3})(#{1,6})((?:\s.*?)?)((?:\s#+)?\s*)$/);
    if (heading) {
        return esc(heading[1]) + mdToken(heading[2], "md-mark")
            + `<span class="md-heading">${mdInline(heading[3], lexical)}</span>` + mdToken(heading[4], "md-mark");
    }
    const definition = text.match(/^( {0,3})(\[(?!\^)[^\]\n]+\]:)(\s*)(\S*)(.*)$/);
    if (definition) {
        return esc(definition[1]) + mdToken(definition[2], "md-link") + esc(definition[3])
            + mdToken(definition[4], "md-url") + mdToken(definition[5], "md-mark");
    }
    let prefix = "";
    let rest = text;
    const quote = rest.match(/^ {0,3}>(?:[ \t]?>)*[ \t]?/);
    if (quote) {
        prefix += mdToken(quote[0], "md-mark");
        rest = rest.slice(quote[0].length);
    }
    const item = rest.match(/^(\s*)([-*+]|\d{1,9}[.)])(?=\s|$)(\s*)(\[[ xX]\](?=\s|$))?/);
    if (item) {
        prefix += esc(item[1]) + mdToken(item[2], "md-list") + esc(item[3]) + mdToken(item[4], "md-mark");
        rest = rest.slice(item[0].length);
    }
    if (/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(rest)) return prefix + mdToken(rest, "md-mark");
    const body = mdInline(rest, lexical, /^\s*\|/.test(rest));
    return prefix + (quote ? `<span class="md-quote">${body}</span>` : body);
}

function mdInline(text: string, lexical: LexicalState, table = false, depth = 0): string {
    // Delimiter matching rescans the line, so pathological lines stay plain.
    if (depth > 6 || text.length > 4000) return esc(text);
    const tokens = new RegExp(MD_INLINE);
    const out = [];
    let plain = 0;
    let match: RegExpExecArray | null;
    while ((match = tokens.exec(text))) {
        const token = match[0];
        if (token[0] === "\\") continue;
        const at = match.index;
        let end = tokens.lastIndex;
        let html = null;
        if (token[0] === "`") {
            const closing = /`+/g;
            closing.lastIndex = end;
            let close;
            while ((close = closing.exec(text)) && close[0].length !== token.length);
            if (close) {
                html = `<span class="md-code">${mdToken(token, "md-mark")}${esc(text.slice(end, close.index))}${mdToken(close[0], "md-mark")}</span>`;
                end = closing.lastIndex;
            }
        } else if (token === "<!--") {
            const close = text.indexOf("-->", end);
            if (close < 0) lexical.comment = "-->";
            end = close < 0 ? text.length : close + 3;
            html = mdToken(text.slice(at, end), "syn-comment");
        } else if (token.endsWith("[")) {
            MD_LINK.lastIndex = at;
            const link = MD_LINK.exec(text);
            if (link) {
                const [, label = "", url, title, ref] = link;
                end = MD_LINK.lastIndex;
                const head = `${mdToken(token, "md-mark")}<span class="md-link">${mdInline(label, {}, false, depth + 1)}</span>`;
                html = url != null
                    ? `${head}${mdToken("](", "md-mark")}${mdToken(url, "md-url")}${mdToken(title, "md-mark")}${mdToken(")", "md-mark")}`
                    : `${head}${mdToken("][", "md-mark")}${mdToken(ref, "md-url")}${mdToken("]", "md-mark")}`;
            }
        } else if (/^<(?:https?:|mailto:)/.test(token)) {
            html = `${mdToken("<", "md-mark")}${mdToken(token.slice(1, -1), "md-url")}${mdToken(">", "md-mark")}`;
        } else if (token.startsWith("<")) {
            html = mdToken(token, "md-html");
        } else if (token.startsWith("http")) {
            html = mdToken(token, "md-url");
        } else if (token === "|") {
            if (table) html = mdToken(token, "md-mark");
        } else {
            const mark = token[0];
            if (mark === "_" && /[\p{L}\p{N}]/u.test(text[at - 1] ?? "")) continue;
            const c = mark === "*" ? "\\*" : mark;
            const closing = new RegExp(`(?=[^\\s${c}])(.*?[^\\s\\\\${c}])${c.repeat(token.length)}(?!${c})${mark === "_" ? "(?![\\p{L}\\p{N}])" : ""}`, "uy");
            closing.lastIndex = end;
            const close = closing.exec(text);
            if (close) {
                end = closing.lastIndex;
                html = `<span class="md-${MD_STYLES[token]}">${mdToken(token, "md-mark")}${mdInline(close[1], {}, table, depth + 1)}${mdToken(token, "md-mark")}</span>`;
            }
        }
        if (html == null) continue;
        if (at > plain) out.push(esc(text.slice(plain, at)));
        out.push(html);
        plain = tokens.lastIndex = end;
    }
    if (plain < text.length) out.push(esc(text.slice(plain)));
    return out.join("");
}

function highlightFile(file: DiffFile): string[][] {
    const cached = highlightedFiles.get(file);
    if (cached) return cached;
    const language = syntaxLanguage(file.path);
    const sides: Record<DiffSide, { next: number | null; lexical: LexicalState }> = {
        old: { next: null, lexical: {} }, new: { next: null, lexical: {} },
    };
    const rows = file.hunks.map((hunk) => hunk.rows.map((row) => {
        let html: string | undefined;
        const lineSides: Array<[DiffSide, number | null | undefined]> = [["old", row.o], ["new", row.n]];
        for (const [side, line] of lineSides) {
            if (line == null) continue;
            const cursor = sides[side];
            // Omitted diff context cannot establish a multiline token's state.
            if (cursor.next !== line) cursor.lexical = {};
            html = highlightLine(row.s, language, cursor.lexical);
            cursor.next = line + 1;
        }
        return html ?? esc(row.s);
    }));
    highlightedFiles.set(file, rows);
    return rows;
}

function externalMarkdownUrl(destination: string): string | undefined {
    let decoder: HTMLTextAreaElement | undefined;
    const url = destination.replace(/\\([!-\/:-@[-`{-~])|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]*);/g, (token, punctuation) => {
        if (typeof punctuation === "string") return punctuation;
        // Only a single syntactically valid reference, never arbitrary markup, reaches the decoder.
        decoder ??= document.createElement("textarea");
        decoder.innerHTML = token;
        return decoder.value;
    });
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return undefined;
    return new URL(url).href;
}

function inline(text: string, allowLinks = true): string {
    // Bound repeated delimiter scans on long lines without dropping any text.
    if (text.length > 4000) return esc(text);
    const tokens = new RegExp(MD_RENDER_TOKENS);
    let html = "";
    let offset = 0;
    for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
        const [token] = match;
        html += esc(text.slice(offset, match.index));
        if (token.startsWith("\\")) html += esc(token.slice(1));
        else if (token.startsWith("`")) {
            const close = closingCodeRun(text, tokens.lastIndex, token.length);
            if (close) {
                html += `<code>${esc(text.slice(tokens.lastIndex, close.index))}</code>`;
                tokens.lastIndex = close.index + close[0].length;
            } else html += esc(token);
        } else if (token === "**") {
            const close = closingInlineDelimiter(text, tokens.lastIndex, "bold");
            if (close > tokens.lastIndex) {
                html += `<strong>${inline(text.slice(tokens.lastIndex, close), allowLinks)}</strong>`;
                tokens.lastIndex = close + token.length;
            } else html += esc(token);
        } else if (allowLinks) {
            const close = closingInlineDelimiter(text, tokens.lastIndex, "label");
            MD_RENDER_DESTINATION.lastIndex = close + 1;
            const link = close < 0 ? null : MD_RENDER_DESTINATION.exec(text);
            if (link) {
                const end = MD_RENDER_DESTINATION.lastIndex;
                const destination = link[1] ?? link[2];
                const href = token === "[" && destination ? externalMarkdownUrl(destination) : undefined;
                html += href
                    ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" data-external-link>${inline(text.slice(tokens.lastIndex, close), false)}</a>`
                    : esc(text.slice(match.index, end));
                tokens.lastIndex = end;
            } else html += esc(token);
        } else {
            html += esc(token);
        }
        offset = tokens.lastIndex;
    }
    return html + esc(text.slice(offset));
}

function md(text: string): string {
    const out: string[] = [];
    let para: string[] = [];
    let code: string[] | null = null;
    let list: "ol" | "ul" | null = null;
    const flush = () => {
        if (para.length) out.push(`<p>${para.map((line) => inline(line)).join("<br>")}</p>`);
        para = [];
        if (list) out.push(`</${list}>`);
        list = null;
    };
    for (const line of String(text ?? "").replace(/\r/g, "").split("\n")) {
        if (code) {
            if (/^\s*```/.test(line)) {
                out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
                code = null;
            } else code.push(line);
            continue;
        }
        if (/^\s*```/.test(line)) {
            flush();
            code = [];
        } else if (!line.trim()) flush();
        else if (/^#{1,6}\s/.test(line)) {
            flush();
            const heading = line.match(/^(#{1,6})\s+(.*)$/);
            if (!heading) continue;
            const [, hashes, title] = heading;
            out.push(`<h${hashes.length}>${inline(title)}</h${hashes.length}>`);
        } else if (/^(?:[-*]|\d+\.)\s+/.test(line)) {
            const match = line.match(/^([-*]|\d+\.)\s+(.*)$/);
            if (!match) continue;
            const [, bullet, item] = match;
            const tag = /^\d/.test(bullet) ? "ol" : "ul";
            if (list !== tag) {
                flush();
                out.push(`<${tag}>`);
                list = tag;
            }
            out.push(`<li>${inline(item)}</li>`);
        } else {
            if (list) flush();
            para.push(line);
        }
    }
    if (code) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
    flush();
    return `<div class="md">${out.join("")}</div>`;
}

function ago(iso: string | null | undefined): string {
    if (!iso) return "";
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 45) return "just now";
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return new Date(iso).toLocaleString();
}

function uuid() {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

// ---------- API ----------

async function api(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { "X-MR-Token": TOKEN };
    if (state.review) headers["X-MR-Review"] = state.review.reviewId;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`/api/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const json: unknown = await res.json().catch(() => ({}));
    // The server switched reviews under this page; catch up so the next attempt targets the review on screen.
    if (res.status === 409) scheduleReload();
    const error = isRecord(json) && isRecord(json.error) && typeof json.error.message === "string" ? json.error.message : null;
    if (!res.ok) throw new Error(error ?? `${res.status} ${res.statusText}`);
    return json;
}

// A scope switch points this page at a different review; nothing derived from the previous one may carry over.
function resetForReview() {
    closeFileMenu(false);
    fileChoice = "";
    fileHistory = null;
    historyRequest = null;
    historyError = "";
    fileFilters = { ...emptyFilters };
    persistPinnedComposers();
    imageUploads.clear();
    pinnedComposers.clear();
    composerContexts.clear();
    state.snapshot = null;
    state.view = { type: "overview" };
    state.selection = null;
    state.pendingJump = null;
    state.open.clear();
    state.pending.clear();
    state.expanded.clear();
    state.collapsedThreads.clear();
    state.usefulnessUpdates.clear();
    state.fileFold.clear();
    state.content = new Map<string, ContentEntry>();
    contentLoads.clear();
    pruneImages(null);
    state.imageViews.clear();
    state.collapsedDirs = null;
    state.archived = [];
    state.historyDiffs.clear();
    state.historySelection.clear();
    closeAgentActivity(false);
    viewRestored = false;
}

let loading: Promise<void> | null = null;
let reloadAgain = false;
let reloadPending = false;
let refreshing = false;
let loadError = "";
let refreshError = "";
let serverRefresh: StateResponse["refresh"];
let renderedStatusHtml = "";
let renderedFooterControlsHtml = "";
// The next state load asks the provider to bypass its cached pull request lookup.
let pullRequestCheckDue = false;
let lastPullRequestCheck = 0;
let quietLoad = false;
const PULL_REQUEST_POLL_MS = 120_000;

function checkPullRequest(): void {
    if (typeof document.visibilityState === "string" && document.visibilityState === "hidden") return;
    pullRequestCheckDue = true;
    if (loading || reloadPending) {
        if (loading) reloadAgain = true;
        return;
    }
    // A background status check keeps the page as it is instead of flashing the refresh indicator.
    quietLoad = true;
    void loadState({ background: true }).catch(() => undefined);
}

function archivedIds(review: Review | null): Set<string> {
    return new Set((review?.completions ?? []).flatMap((c) => c.archivedThreadIds));
}

const latestCompletion = (): ReviewCompletion | null => state.review?.completions?.at(-1) ?? null;
const findAnyThread = (threadId: string) => state.review?.threads.find((t) => t.threadId === threadId)
    ?? state.archived.find((t) => t.threadId === threadId);

function renderLoadStatus(): void {
    const status = $("#review-status");
    const footerControls = $("#review-status-controls");
    if (!status || !footerControls) return;
    const refreshFailure = refreshError || (serverRefresh?.status === "error" ? serverRefresh.error : "");
    const pending = (Boolean(loading) && !quietLoad) || reloadPending || refreshing || (!loadError && !refreshFailure && serverRefresh?.status === "refreshing");
    const error = loadError || refreshFailure;
    const failureLabel = loadError ? "Could not load the current review" : "Could not refresh from the working tree";
    const errorText = error.trim();
    const punctuation = /[.!?…]$/u.test(errorText) ? "" : ".";
    status.hidden = !pending && !error;
    status.className = error && !pending ? "review-status del" : "review-status muted";
    const message = pending
        ? state.review ? "Refreshing review and Overview... Showing the last loaded data." : "Loading review and Overview..."
        : error ? `${failureLabel}: ${esc(errorText)}${punctuation} ${state.review ? "Showing the last loaded data." : ""}` : "";
    const retry = error && !pending ? `<button type="button" data-action="refresh">Retry</button>` : "";
    const html = message ? `<span class="review-status-message">${message}</span>${retry}` : "";
    if (renderedStatusHtml !== html) {
        status.innerHTML = html;
        renderedStatusHtml = html;
    }
    const controls: string[] = [];
    if (state.extensionVersion) {
        const { version, buildId, builtAt } = state.extensionVersion;
        const built = builtAt ? new Date(builtAt) : null;
        const date = built && !Number.isNaN(built.getTime())
            ? built.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
            : "";
        const detail = `Self-Review extension version ${version}, build ${buildId}${date ? `, built ${built?.toISOString()}` : ""}`;
        controls.push(`<span class="pill mono review-extension-version" tabindex="0" title="${esc(detail)}" aria-label="${esc(detail)}">v${esc(version)} · ${date ? esc(date) : `build ${esc(buildId)}`}</span>`);
    }
    if (state.settings && deliveryRepoMode() === "ask") {
        const chosen = deliveryMode();
        if (chosen) controls.push(`<button class="link" data-action="delivery-reask" title="This review sends comments: ${esc(DELIVERY[chosen].pill)}. Choose again.">Change delivery</button>`);
    }
    const controlsHtml = controls.join("");
    if (renderedFooterControlsHtml !== controlsHtml) {
        footerControls.innerHTML = controlsHtml;
        renderedFooterControlsHtml = controlsHtml;
    }
}

// Set while a load the reader asked for is pending; its render rebuilds the main pane even when the markup is unchanged.
let foregroundLoad = false;

// A background load follows a server event or status poll; the reader did not ask for it.
async function loadState(options: { background?: boolean } = {}) {
    if (!options.background) foregroundLoad = true;
    clearTimeout(reloadTimer);
    reloadPending = false;
    if (loading) {
        reloadAgain = true;
        return loading;
    }
    loadError = "";
    loading = Promise.resolve().then(async () => {
        do {
            reloadAgain = false;
            const checkPullRequest = pullRequestCheckDue;
            pullRequestCheckDue = false;
            const data = parseState(await api("GET", checkPullRequest ? "state?pullRequest=refresh" : "state"));
            const settingsState = settingsApi.readState(data.settingsPayload);
            if (checkPullRequest) lastPullRequestCheck = Date.now();
            const rev = data.review.currentRevisionId;
            const snapshot = !rev ? null : state.review?.reviewId !== data.review.reviewId || state.snapshot?.revisionId !== rev
                ? parseSnapshot(await api("GET", `snapshot/${rev}`)) : state.snapshot;
            if (snapshot && snapshot.revisionId !== rev) throw new Error("Snapshot does not match the review revision.");
            if (snapshot && snapshot !== state.snapshot && state.review?.reviewId === data.review.reviewId && !reloadAgain) await preloadContent(snapshot);
            // An event received during any request invalidates the result before it reaches the screen.
            if (reloadAgain) continue;
            const reviewChanged = state.review?.reviewId !== data.review.reviewId;
            if (state.review && reviewChanged) resetForReview();
            else if (state.review && state.review.currentRevisionId !== data.review.currentRevisionId) pinComposers();
            state.review = data.review;
            const archived = archivedIds(data.review);
            state.archived = data.review.threads.filter((t) => archived.has(t.threadId));
            if (archived.size) state.review.threads = data.review.threads.filter((t) => !archived.has(t.threadId));
            for (const id of state.historySelection) if (!archived.has(id)) state.historySelection.delete(id);
            state.extensionVersion = data.extensionVersion;
            if (reviewChanged) restorePinnedComposers(data.review.reviewId);
            if (state.snapshot !== snapshot) pruneImages(snapshot);
            state.snapshot = snapshot;
            serverRefresh = data.refresh;
            refreshError = "";
            state.reviewSkillsAvailable = data.reviewSkillsAvailable === true;
            state.pullRequest = data.pullRequest ?? null;
            state.pullRequestStatus = data.pullRequestStatus ?? null;
            state.settings = settingsState.settings;
            state.agentReviewAvailable = data.agentReviewAvailable;
            state.agentReviewSettings = settingsState.agentReviewSettings;
            state.agentReviewSettingsAvailable = settingsState.agentReviewSettingsAvailable;
            state.agentReviewSettingsError = settingsState.agentReviewSettingsError ?? "";
            state.agentReviewSuggestedModels = data.agentReviewSuggestedModels;
            if (data.session) state.busy = data.session.busy;
            restoreView();
            const background = !foregroundLoad;
            foregroundLoad = false;
            render({ background });
        } while (reloadAgain);
    }).catch((error: unknown) => {
        loadError = errorMessage(error);
        throw error;
    }).finally(() => {
        const retryQueued = reloadAgain;
        reloadAgain = false;
        loading = null;
        quietLoad = false;
        renderLoadStatus();
        if (retryQueued) scheduleReload();
    });
    renderLoadStatus();
    return loading;
}

let reloadTimer: number | undefined;
function scheduleReload() {
    reloadPending = true;
    quietLoad = false;
    renderLoadStatus();
    clearTimeout(reloadTimer);
    if (loading) {
        reloadAgain = true;
        reloadPending = false;
        return;
    }
    // loadState already reports failures in the persistent status footer.
    reloadTimer = window.setTimeout(() => loadState({ background: true }).catch(() => undefined), 120);
}

async function refreshReview(): Promise<void> {
    refreshing = true;
    loadError = "";
    refreshError = "";
    pullRequestCheckDue = true;
    renderLoadStatus();
    try {
        await api("POST", "refresh", {});
        // An unchanged capture keeps the current revision, so retry its failed images here.
        pruneImages(state.snapshot);
        await loadState();
    } catch (error) {
        refreshError = errorMessage(error);
        throw error;
    } finally {
        refreshing = false;
        renderLoadStatus();
    }
}

function connect() {
    const es = new EventSource(`/api/events?t=${encodeURIComponent(TOKEN)}`);
    es.addEventListener("refresh", (event: MessageEvent<string>) => onRefreshProgress(event));
    es.addEventListener("hello", (event: MessageEvent<string>) => {
        // A reconnect can restore access to the same revision without a snapshot change.
        const retry = new Set<string>();
        for (const [key, entry] of state.images) {
            if ((entry.status === "failed" && entry.interrupted) || (entry.status === "loading" && state.connection === "lost")) {
                state.images.delete(key);
                retry.add(key);
            }
        }
        state.connection = "open";
        // The observer already released these blocks, and unchanged markup can skip rendering.
        if (retry.size) repaintImageDiffs(file => IMAGE_SIDES.some(side =>
            retry.has(imageKey(file.path, side, file.imageSides?.[side] ?? ""))));
        const payload: unknown = JSON.parse(event.data);
        state.busy = isRecord(payload) && typeof payload.busy === "boolean" ? payload.busy : null;
        scheduleReload();
    });
    es.addEventListener("changed", scheduleReload);
    // The extension's web assets changed on disk (dev hot reload).
    es.addEventListener("assets", () => location.reload());
    es.addEventListener("session", (event: MessageEvent<string>) => {
        const payload: unknown = JSON.parse(event.data);
        state.busy = isRecord(payload) && typeof payload.busy === "boolean" ? payload.busy : null;
        renderTop();
    });
    es.onerror = () => {
        state.connection = "lost";
        renderTop();
    };
}

// ---------- Drafts & view persistence ----------

const draftKey = (key: string) => `sr:${state.review?.reviewId}:draft:${key}`;
const getDraft = (key: string) => localStorage.getItem(draftKey(key)) ?? "";
function setDraft(key: string, value: string): void {
    if (value) localStorage.setItem(draftKey(key), value);
    else localStorage.removeItem(draftKey(key));
}

const draftImageKey = (key: string) => `${draftKey(key)}:images`;
const imageUploads = new Map<string, { key: string }>();
function getDraftImages(key: string): string[] {
    try {
        const ids: unknown = JSON.parse(localStorage.getItem(draftImageKey(key)) ?? "[]");
        return isStringArray(ids) ? ids : [];
    } catch (error) {
        if (error instanceof SyntaxError) return [];
        throw error;
    }
}
function setDraftImages(key: string, ids: string[]): void {
    if (ids.length) localStorage.setItem(draftImageKey(key), JSON.stringify(ids));
    else localStorage.removeItem(draftImageKey(key));
}
function imagesHtml(ids: readonly string[], key?: string, disabled = false): string {
    if (!ids.length) return "";
    return `<div class="comment-images">${ids.map((id, i) => {
        const label = `Attached image ${i + 1}`;
        const url = `/api/comment-images/${encodeURIComponent(id)}?review=${encodeURIComponent(state.review?.reviewId ?? "")}&t=${encodeURIComponent(TOKEN)}`;
        return `<div><a href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(url)}" alt="${label}"></a>`
            + (key === undefined ? "" : `<button type="button" aria-label="Remove ${label.toLowerCase()}" data-action="remove-image" data-key="${esc(key)}" data-image="${esc(id)}"${disabled ? " disabled" : ""}>×</button>`) + `</div>`;
    }).join("")}</div>`;
}

function saveView(): void {
    if (state.review) sessionStorage.setItem(`sr:${state.review.reviewId}:view`, JSON.stringify(state.view));
}
let viewRestored = false;
function restoreView(): void {
    if (viewRestored || !state.review) return;
    viewRestored = true;
    try {
        const value: unknown = JSON.parse(sessionStorage.getItem(`sr:${state.review.reviewId}:view`) ?? "null");
        if (isView(value) && (value.type !== "history" || latestCompletion())) state.view = value;
    } catch { /* ignore */ }
}

function collapsedDirs(): Set<string> {
    if (!state.collapsedDirs) {
        try {
            const value: unknown = JSON.parse(localStorage.getItem(`sr:${state.review?.reviewId}:collapsed`) ?? "[]");
            state.collapsedDirs = isStringArray(value) ? new Set(value) : new Set();
        } catch {
            state.collapsedDirs = new Set();
        }
    }
    return state.collapsedDirs;
}
function setDirCollapsed(dir: string, collapsed: boolean): void {
    const review = state.review;
    if (!review) return;
    const set = collapsedDirs();
    if (collapsed) set.add(dir);
    else set.delete(dir);
    localStorage.setItem(`sr:${review.reviewId}:collapsed`, JSON.stringify([...set]));
}
function expandAncestors(path: string): void {
    for (const dir of collapsedDirs()) {
        if (dir === "" || path.startsWith(`${dir}/`)) setDirCollapsed(dir, false);
    }
}

// ---------- File tree ----------

const inDir = (path: string, dir: string) => dir === "" || path.startsWith(`${dir}/`);
const filesUnder = (dir: string) => (state.snapshot?.files ?? []).filter((f) => inDir(f.path, dir)).sort((a, b) => a.path.localeCompare(b.path));
const repoName = () => state.settings?.repoName ?? (state.review?.repoRoot ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "All files";

// Folders first, then files; chains of single-child folders are compacted like ADO ("src/Common/Foo").
function buildTree(files: DiffFile[]): FileTreeNode {
    const root: FileTreeNode = { name: repoName(), path: "", dirs: new Map<string, FileTreeNode>(), files: [], children: [] };
    for (const f of files) {
        const parts = f.path.split("/");
        let node = root;
        for (let i = 0; i < parts.length - 1; i++) {
            const part = parts[i];
            if (part === undefined) continue;
            if (!node.dirs.has(part)) node.dirs.set(part, { name: part, path: parts.slice(0, i + 1).join("/"), dirs: new Map<string, FileTreeNode>(), files: [], children: [] });
            const next = node.dirs.get(part);
            if (next) node = next;
        }
        node.files.push(f);
    }
    const finish = (node: FileTreeNode): FileTreeNode => {
        node.children = [...node.dirs.values()].map((dir) => {
            let d = dir;
            while (!d.files.length && d.dirs.size === 1) {
                const only = d.dirs.values().next().value;
                if (!only) break;
                d = { ...only, name: `${d.name}/${only.name}` };
            }
            return finish(d);
        }).sort((a, b) => a.name.localeCompare(b.name));
        node.files.sort((a, b) => a.path.localeCompare(b.path));
        return node;
    };
    return finish(root);
}

// ---------- Diff helpers ----------

function hunkAnchorRange(hunk: DiffHunk): { side: DiffSide; startLine: number; endLine: number } | null {
    const side = hunk.rows.some((r) => r.t === "add") ? "new" : "old";
    const key = side === "old" ? "o" : "n";
    const nums = hunk.rows.map((r) => r[key]).filter((v) => v != null);
    return nums.length ? { side, startLine: Math.min(...nums), endLine: Math.max(...nums) } : null;
}

function selectionRange(file: DiffFile, sel: Selection): { side: DiffSide; startLine: number; endLine: number } {
    const rows = file.hunks[sel.hunk].rows.slice(sel.from, sel.to + 1);
    const side = rows.every((r) => r.t === "del") ? "old" : "new";
    const key = side === "old" ? "o" : "n";
    const nums = rows.map((r) => r[key]).filter((v) => v != null);
    return { side, startLine: Math.min(...nums), endLine: Math.max(...nums) };
}

function lineComposerKey(path: string, range: ReturnType<typeof selectionRange>): string {
    return `line:${path}:${range.side}:${range.startLine}-${range.endLine}`;
}

function clearMatchingSelection(key: string): void {
    const sel = state.selection;
    if (!sel || !key.startsWith("line:")) return;
    const file = displayFile(sel.path);
    if (file && key === lineComposerKey(sel.path, selectionRange(file, sel))) state.selection = null;
}

const fileOf = (p: string | undefined) => state.snapshot?.files.find((f) => f.path === p) ?? null;

// ADO parity: selecting a file shows the whole file (changes inline); folders show diffs only.
// The full view interleaves unchanged "gap" hunks with the snapshot hunks, so selection,
// placement, and anchoring keep working on the same { hunks: [{ rows }] } shape.
function needsContent(file: DiffFile): boolean {
    return !file.binary && file.status !== "added" && file.status !== "deleted" && file.hunks.length > 0;
}

const contentLoads = new Map<string, Promise<void>>();

function loadContent(rev: string, file: DiffFile): Promise<void> {
    const reviewId = state.review?.reviewId;
    const cache = state.content;
    const key = `${rev}:${file.path}`;
    const requestKey = JSON.stringify([reviewId, rev, file.path]);
    let load = contentLoads.get(requestKey);
    if (!load) {
        cache.set(key, { status: "loading" });
        load = api("GET", `content/${encodeURIComponent(rev)}?path=${encodeURIComponent(file.path)}`)
            .then((data) => { cache.set(key, parseContent(data, file)); })
            .catch((err: unknown) => { cache.set(key, { status: "unavailable", reason: errorMessage(err) }); })
            .finally(() => {
                if (contentLoads.get(requestKey) === load) contentLoads.delete(requestKey);
            });
        contentLoads.set(requestKey, load);
    }
    return load;
}

// A new revision of the open file loads its full text before it is shown, so the update renders once
// instead of first collapsing the file to its changes and losing the reader's place.
async function preloadContent(snapshot: Snapshot): Promise<void> {
    const reviewId = state.review?.reviewId;
    while (!reloadAgain && state.review?.reviewId === reviewId) {
        const view = state.view;
        if (view.type !== "file") return;
        const file = snapshot.files.find((f) => f.path === view.path);
        if (!file || !needsContent(file) || state.content.get(`${snapshot.revisionId}:${file.path}`)?.status === "ready") return;
        await loadContent(snapshot.revisionId, file);
        if (state.view.type === "file" && state.view.path === view.path) return;
    }
}

function contentEntry(file: DiffFile): ContentEntry {
    const rev = state.snapshot?.revisionId;
    if (!rev) return { status: "unavailable", reason: "missing" };
    const key = `${rev}:${file.path}`;
    const cache = state.content;
    const entry = state.content.get(key);
    if (entry) return entry;
    void loadContent(rev, file).then(() => {
        if (state.content === cache && state.view.type === "file" && state.view.path === file.path && !state.dragging) {
            render({ background: true });
            revealPendingJump();
        }
    });
    return state.content.get(key) ?? { status: "loading" };
}

function buildFullFile(file: DiffFile, lines: string[]): DiffFile {
    const hunks: DiffHunk[] = [];
    let nextNew = 1;
    let nextOld = 1;
    const gap = (untilNew: number): void => {
        const rows: DiffRow[] = [];
        for (let n = nextNew; n < untilNew; n++) rows.push({ t: "ctx", o: nextOld + (n - nextNew), n, s: lines[n - 1] ?? "" });
        if (rows.length) hunks.push({ gap: true, rows });
        nextOld += Math.max(0, untilNew - nextNew);
        nextNew = Math.max(nextNew, untilNew);
    };
    for (const hunk of file.hunks) {
        const newStart = hunk.newStart ?? 1;
        const newLines = hunk.newLines ?? 0;
        const oldStart = hunk.oldStart ?? 1;
        const oldLines = hunk.oldLines ?? 0;
        gap(newLines > 0 ? newStart : newStart + 1);
        hunks.push(hunk);
        nextNew = (newLines > 0 ? newStart : newStart + 1) + newLines;
        nextOld = (oldLines > 0 ? oldStart : oldStart + 1) + oldLines;
    }
    gap(lines.length + 1);
    return { ...file, hunks, full: true };
}

// The file object rendered for a path in the current view: full file in file view when loaded.
function displayFile(path: string): DiffFile | null {
    const file = fileOf(path);
    if (!file || state.view.type !== "file" || state.view.path !== path || !needsContent(file)) return file;
    const entry = contentEntry(file);
    if (state.selection?.path === path && state.selection.full === false) return file;
    return entry.status === "ready" ? entry.full : file;
}

// Where a thread renders inside a file view, or null when it cannot be placed in the diff.
function placeThread(thread: ReviewThread, file: DiffFile | null): { where: "file" } | { where: "hunk"; hunk: number } | { where: "row"; hunk: number; row: number } | null {
    const loc = thread.location;
    if (!file || !loc || loc.path !== file.path) return null;
    if (thread.kind === "file") return { where: "file" };
    if (loc.state === "outdated") return null;
    if (loc.startLine === undefined || loc.endLine === undefined) return null;
    const key = loc.side === "old" ? "o" : "n";
    for (let h = 0; h < file.hunks.length; h++) {
        const hunk = file.hunks[h];
        if (thread.kind === "change") {
            if (hunk.gap) continue;
            const r = hunkAnchorRange(hunk);
            if (r && r.side === loc.side && r.startLine <= loc.endLine && r.endLine >= loc.startLine) return { where: "hunk", hunk: h };
            continue;
        }
        for (let i = hunk.rows.length - 1; i >= 0; i--) {
            if (hunk.rows[i][key] === loc.endLine) return { where: "row", hunk: h, row: i };
        }
    }
    return null;
}

function isPlaced(thread: ReviewThread): boolean {
    if (thread.kind === "overview") return true;
    return placeThread(thread, fileOf(thread.location?.path)) !== null;
}

function threadViewContext(viewType: View["type"] = state.view.type): ThreadViewContext {
    const review = state.review;
    const threads = review?.threads ?? [];
    const showLocationThreadIds = viewType === "agent-comments" ? threads.map((thread) => thread.threadId)
        : viewType === "overview" ? threads.filter((thread) =>
            thread.status !== "active" || (thread.kind !== "overview" && !isPlaced(thread)),
        ).map((thread) => thread.threadId)
        : [];
    const replyComposers = Object.fromEntries(threads.map((thread) => {
        const key = replyKey(thread.threadId);
        const pending = state.pending.get(key);
        return [thread.threadId, {
            focused: document.activeElement instanceof HTMLTextAreaElement && document.activeElement.dataset.composer === key,
            draft: getDraft(key),
            imageIds: getDraftImages(key),
            open: state.open.has(key),
            batching: deliveryMode() !== "immediate",
            pending: Boolean(pending),
            sending: Boolean(pending?.sending),
            uploading: imageUploads.has(key),
            error: pending?.error,
            revisionId: review?.currentRevisionId,
        }];
    }));
    const approvals = Object.fromEntries(threads.flatMap((thread) => thread.agentReview
        ? [[thread.threadId, findingApproval(thread, review?.currentRevisionId)]]
        : []));
    return {
        placedThreadIds: threads.filter(isPlaced).map((thread) => thread.threadId),
        showLocationThreadIds,
        currentRevisionId: review?.currentRevisionId,
        collapsedThreadIds: [...state.collapsedThreads],
        expandedThreadIds: [...state.expanded],
        pendingStatuses: Object.fromEntries(state.statusUpdates),
        pendingUsefulnessThreadIds: [...state.usefulnessUpdates],
        approvingThreadIds: [...state.approving],
        approvals,
        busy: state.busy,
        now: Date.now(),
        replyComposers,
        lessons: review?.lessons ?? [],
    };
}

const STATUS_LETTER: Record<DiffFile["status"], string> = { modified: "M", added: "A", deleted: "D", renamed: "R" };

// ---------- Rendering ----------

// The reader's place: the visible discussion, evidence or code line and its position on screen.
// Rows are matched by content and line number, since an update above them renumbers or re-renders them.
type RowKey = { path: string; t: string; o: string; n: string; text: string };
type ViewAnchor = {
    view: string;
    screenTop: number;
    threadId?: string;
    messageId?: string;
    evidenceKey?: string;
    row?: RowKey;
};

function rowKey(row: HTMLElement): RowKey | null {
    const cells = row instanceof HTMLTableRowElement ? row.cells : null;
    const path = row.closest<HTMLElement>("[data-file]")?.dataset.file;
    if (!cells || cells.length < 4 || !path) return null;
    const t = ["add", "del", "ctx"].find((c) => row.classList.contains(c)) ?? "";
    return { path, t, o: cells[0].textContent ?? "", n: cells[1].textContent ?? "", text: cells[3].textContent ?? "" };
}

const ANCHOR_SELECTOR = ".file-section[data-file] tr.row, [data-thread-id], .msg[data-message-id], .finding-evidence[data-history-key]";
let renderedView = "";
// An anchor that could only be placed approximately, e.g. while the file shows only its changes; it is kept
// until the reader scrolls, so the next render can return to the exact line.
let heldAnchor: { anchor: ViewAnchor; scrollTop: number } | null = null;

function captureAnchor(main: HTMLElement): ViewAnchor | null {
    if (typeof main.getBoundingClientRect !== "function" || main.scrollTop <= 0) return null;
    if (heldAnchor?.anchor.view === renderedView && heldAnchor.scrollTop === main.scrollTop) return heldAnchor.anchor;
    heldAnchor = null;
    const box = main.getBoundingClientRect();
    const candidates = main.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR);
    let found: HTMLElement | null = null;
    let top = 0;
    for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (found && !found.contains(el)) break;
        const rect = el.getBoundingClientRect();
        if (!rect.height || rect.bottom <= box.top) continue;
        if (rect.top >= box.bottom) break;
        found = el;
        top = rect.top;
    }
    if (!found) return null;
    const anchor: ViewAnchor = { view: renderedView, screenTop: top };
    if (found.dataset.historyKey) return { ...anchor, evidenceKey: found.dataset.historyKey };
    if (found.dataset.messageId) return { ...anchor, messageId: found.dataset.messageId };
    if (found.dataset.threadId) return { ...anchor, threadId: found.dataset.threadId };
    const row = rowKey(found);
    return row && { ...anchor, row };
}

// The rendered element for an anchor; exact when it is the same line or discussion, otherwise the nearest line.
function findAnchor(main: HTMLElement, anchor: ViewAnchor): { el: HTMLElement; exact: boolean } | null {
    if (anchor.evidenceKey) {
        const el = main.querySelector<HTMLElement>(`.finding-evidence[data-history-key="${CSS.escape(anchor.evidenceKey)}"]`);
        return el?.getBoundingClientRect().height ? { el, exact: true } : null;
    }
    if (anchor.messageId) {
        const el = main.querySelector<HTMLElement>(`.msg[data-message-id="${CSS.escape(anchor.messageId)}"]`);
        return el?.getBoundingClientRect().height ? { el, exact: true } : null;
    }
    if (anchor.threadId) {
        const el = main.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(anchor.threadId)}"]`);
        return el?.getBoundingClientRect().height ? { el, exact: true } : null;
    }
    const want = anchor.row;
    const section = want && Array.from(main.querySelectorAll<HTMLElement>(".file-section[data-file]")).find((s) => s.dataset.file === want.path);
    if (!want || !section) return null;
    const distance = (o: string, n: string) => want.o && o ? Math.abs(Number(o) - Number(want.o))
        : want.n && n ? Math.abs(Number(n) - Number(want.n)) : Infinity;
    const rows = section.querySelectorAll<HTMLTableRowElement>("tr.row");
    let best: { el: HTMLElement; rank: number; distance: number } | null = null;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.cells.length < 4) continue;
        const o = row.cells[0].textContent ?? "";
        const n = row.cells[1].textContent ?? "";
        const sameText = row.cells[3].textContent === want.text;
        if (sameText && o === want.o && n === want.n && row.classList.contains(want.t)) return { el: row, exact: true };
        // Base line numbers stay put when lines are added above, so the same text at the same old line is the same line.
        const rank = sameText && want.o && o === want.o ? 1 : sameText ? 2 : 3;
        const d = distance(o, n);
        if (!best || rank < best.rank || (rank === best.rank && d < best.distance)) best = { el: row, rank, distance: d };
    }
    return best && best.distance !== Infinity ? { el: best.el, exact: best.rank < 3 } : null;
}

// Where a comment being written sits in a diff, so it can stay there after the diff changes. Unlike the reader's
// place, it is only found again from unambiguous evidence, never by its new line number, which an identical line added
// above can take: a line by its base line number while the diff keeps that base, otherwise by the lines next to it;
// a change by its changed lines and their base positions or surrounding context.
type Copies = { count: number; index: number };
type Separator = { text: string; before: number; after: number };
type LinePlace = {
    line: string; o: string; base: string; above: string[]; below: string[];
    siteStart?: number; afterOld?: number; uniqueAtSite?: boolean; separators?: Separator[];
    copies?: Copies; newSideCopies?: Copies;
};
const PLACE_CONTEXT = 3;
const rowLine = (row: DiffRow) => `${row.t} ${row.s}`;
const isBoundary = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isCopies = (v: unknown): v is Copies => isRecord(v) && isBoundary(v.count) && isBoundary(v.index) && v.index < v.count;
const isLinePlace = (value: unknown): value is LinePlace => isRecord(value) && typeof value.line === "string"
    && (value.afterOld === undefined || isBoundary(value.afterOld))
    && (value.siteStart === undefined || (isBoundary(value.siteStart) && value.afterOld !== undefined && value.siteStart <= value.afterOld))
    && (value.uniqueAtSite === undefined || typeof value.uniqueAtSite === "boolean")
    && (value.separators === undefined || (Array.isArray(value.separators) && value.separators.length <= 2
        && value.separators.every(s => isRecord(s) && typeof s.text === "string" && isBoundary(s.before) && isBoundary(s.after))))
    && (value.copies === undefined || isCopies(value.copies)) && (value.newSideCopies === undefined || isCopies(value.newSideCopies))
    && typeof value.o === "string" && typeof value.base === "string" && isStringArray(value.above) && isStringArray(value.below);
const placeAbove = (rows: DiffRow[], i: number) => rows.slice(Math.max(0, i - PLACE_CONTEXT), i).reverse().map((row) => row.s);
const placeBelow = (rows: DiffRow[], i: number) => rows.slice(i + 1, i + 1 + PLACE_CONTEXT).map((row) => row.s);
// The commit whose lines the current diff's base line numbers count.
const diffBase = () => state.snapshot?.baseCommit ?? "";

// A zero-length old range starts immediately after oldStart, not before it.
const oldBeforeHunk = (hunk: DiffHunk) => hunk.oldStart === undefined ? undefined : hunk.oldStart - (hunk.oldLines === 0 ? 0 : 1);

// Git lists the deletions before the additions of a replacement. An added row may have survived at
// any boundary in that deleted span; a pure insertion has just one possible boundary.
function insertionSite(hunk: DiffHunk, firstAddition: number): { start: number; end: number } | undefined {
    let first = firstAddition;
    while (first > 0 && hunk.rows[first - 1].t === "del") first--;
    const end = hunk.rows[firstAddition - 1]?.o ?? oldBeforeHunk(hunk);
    if (end === undefined) return undefined;
    return { start: end - (firstAddition - first), end };
}

function copyEdge(rows: DiffRow[], i: number, direction: -1 | 1) {
    let count = 0, last = i;
    for (let j = i + direction; j >= 0 && j < rows.length; j += direction) {
        const other = rows[j];
        if (other.s !== rows[i].s || other.t !== rows[i].t) break;
        count++;
        last = j;
    }
    return { count, last };
}

// When two runs of identical additions share a site, remember a line between them. Its occurrence
// counts on either side distinguish the runs even if the same separator occurs more than once.
function additionSeparators(rows: DiffRow[], first: number, last: number, i: number, copies: Copies): Separator[] {
    const start = i - copies.index, end = start + copies.count - 1;
    const texts = new Set<string>();
    for (let j = first; j <= last; j++) {
        if (rows[j].s !== rows[i].s) continue;
        if (j < start) texts.add(rows[start - 1].s);
        if (j > end) texts.add(rows[end + 1].s);
    }
    return [...texts].map(text => {
        let before = 0, after = 0;
        for (let j = first; j <= last; j++) {
            if (rows[j].s === text) {
                if (j < i) before++;
                else after++;
            }
        }
        return { text, before, after };
    });
}

function betweenSeparators(rows: DiffRow[], first: number, separators: Separator[]) {
    let start = first, end = rows.length;
    for (const { text, before, after } of separators) {
        let seen = 0;
        for (let i = first; rows[i]?.t === "add"; i++) {
            if (rows[i].s !== text) continue;
            if (++seen === before) start = Math.max(start, i + 1);
            if (seen === before + 1) end = Math.min(end, i);
        }
        if (seen !== before + after) return null;
    }
    return { start, end };
}

// Hunk boundaries are a display detail. Locate new-file neighbors by consecutive line numbers,
// including rendered gap rows but never crossing an omitted line.
function newSideLines(hunks: DiffHunk[]) {
    const lines = new Map<number, string>();
    for (const { rows } of hunks) {
        for (const { n, s } of rows) if (n != null) lines.set(n, s);
    }
    const neighbors = (n: number, step: -1 | 1) => {
        const found: string[] = [];
        for (let k = 1; k <= PLACE_CONTEXT; k++) {
            const text = lines.get(n + k * step);
            if (text === undefined) break;
            found.push(text);
        }
        return found;
    };
    return {
        context: (n: number) => ({ above: neighbors(n, -1), below: neighbors(n, 1) }),
        run(n: number) {
            const text = lines.get(n);
            let first = n, last = n;
            if (text !== undefined) {
                while (lines.get(first - 1) === text) first--;
                while (lines.get(last + 1) === text) last++;
            }
            return { first, last };
        },
    };
}

function linePlace(hunks: DiffHunk[], h: number, i: number, base: string): LinePlace {
    const hunk = hunks[h];
    const row = hunk.rows[i];
    const index = copyEdge(hunk.rows, i, -1).count;
    const copies = { index, count: index + 1 + copyEdge(hunk.rows, i, 1).count };
    let newSideCopies: Copies | undefined;
    let context: Pick<LinePlace, "above" | "below">;
    if (row.n != null) {
        const lines = newSideLines(hunks);
        const run = lines.run(row.n);
        newSideCopies = { count: run.last - run.first + 1, index: row.n - run.first };
        context = lines.context(row.n);
    } else {
        context = { above: placeAbove(hunk.rows, i), below: placeBelow(hunk.rows, i) };
    }
    let site: ReturnType<typeof insertionSite>;
    let uniqueAtSite: boolean | undefined;
    let separators: Separator[] | undefined;
    if (row.t === "add") {
        let first = i, last = i;
        while (hunk.rows[first - 1]?.t === "add") first--;
        while (hunk.rows[last + 1]?.t === "add") last++;
        site = insertionSite(hunk, first);
        separators = additionSeparators(hunk.rows, first, last, i, copies);
        uniqueAtSite = copies.count === 1 && !separators.length;
    }
    return { line: rowLine(row), o: `${row.o ?? ""}`, siteStart: site?.start, afterOld: site?.end, uniqueAtSite, separators, copies, newSideCopies, base, ...context };
}

// The row key (`r<hunk>:<row>`) of a remembered line in a diff against `base`, or null when no row is unambiguously
// that line.
function findLine(want: LinePlace, hunks: DiffHunk[], base: string): string | null {
    // A base line number names one line of the base, which lines added above do not change. When that line is deleted
    // or replaced, an identical line elsewhere with the same neighbours is a different line, so nothing is found.
    const identity = want.o && want.base && want.base === base ? want.o : "";
    const sameBaseAddition = want.base !== "" && want.base === base && want.line.startsWith("add ");
    const changedBase = !!(want.base && base && want.base !== base);
    const newSide = changedBase && !want.line.startsWith("del ");
    const copies = newSide ? want.newSideCopies : want.copies;
    const newLines = !identity && !want.line.startsWith("del ") ? newSideLines(hunks) : null;
    let newRun: { first: number; last: number } | undefined;
    const matches = (row: DiffRow) => rowLine(row) === want.line || (changedBase
        && ((row.t === "ctx" && `add ${row.s}` === want.line) || (row.t === "add" && `ctx ${row.s}` === want.line)));
    const agree = (wanted: string[], near: string[]) => {
        // Nearby edits can shift the context window while preserving its lines and order.
        const scores = Array.from({ length: wanted.length + 1 }, () => Array<number>(near.length + 1).fill(0));
        for (let i = 0; i < wanted.length; i++) {
            for (let j = 0; j < near.length; j++) {
                scores[i + 1][j + 1] = wanted[i] === near[j]
                    ? scores[i][j] + 1 : Math.max(scores[i][j + 1], scores[i + 1][j]);
            }
        }
        return scores[wanted.length][near.length];
    };
    let best: { key: string; score: number; ambiguous: boolean } | null = null;
    let tied = false;
    let candidates = 0;
    let exactSite = false;
    for (let h = 0; h < hunks.length; h++) {
        const rows = hunks[h].rows;
        let site: ReturnType<typeof insertionSite>;
        let bounds: ReturnType<typeof betweenSeparators> | undefined;
        let lastCopy = -1, count = 0, index = 0;
        for (let i = 0; i < rows.length; i++) {
            if (sameBaseAddition && rows[i].t === "add" && rows[i - 1]?.t !== "add") {
                site = insertionSite(hunks[h], i);
                bounds = want.separators?.length ? betweenSeparators(rows, i, want.separators) : undefined;
            }
            if (!matches(rows[i])) continue;
            if (sameBaseAddition) {
                const start = want.siteStart ?? want.afterOld;
                if (!site || start === undefined || want.afterOld === undefined || start > site.end || want.afterOld < site.start) continue;
                if (bounds === null || (bounds && (i < bounds.start || i >= bounds.end))) continue;
                exactSite = start === site.start && want.afterOld === site.end;
            }
            candidates++;
            if (identity) {
                if (`${rows[i].o ?? ""}` === identity) return `r${h}:${i}`;
                continue;
            }
            const n = rows[i].n;
            if (newSide && newLines && n != null) {
                if (!newRun || n > newRun.last || n < newRun.first) newRun = newLines.run(n);
                count = newRun.last - newRun.first + 1;
                index = n - newRun.first;
            } else if (i > lastCopy) {
                const edge = copyEdge(rows, i, 1);
                lastCopy = edge.last;
                count = edge.count + 1;
                index = 0;
            } else index++;
            // Context can identify a run, not which identical copy was inserted or removed. An unchanged
            // run preserves the draft's ordinal; a changed run must not win on an asymmetric context score.
            const ambiguous = copies ? count !== copies.count : count !== 1 || want.above[0] === rows[i].s || want.below[0] === rows[i].s;
            if (!ambiguous && index !== (copies?.index ?? 0)) continue;
            const near = newLines && n != null ? newLines.context(n) : { above: placeAbove(rows, i), below: placeBelow(rows, i) };
            const score = agree(want.above, near.above) + agree(want.below, near.below);
            if (best && score === best.score) tied = true;
            else if (!best || score > best.score) {
                best = { key: `r${h}:${i}`, score, ambiguous };
                tied = false;
            }
        }
    }
    if (!best || tied || best.ambiguous) return null;
    if (sameBaseAddition && want.uniqueAtSite === false && !want.separators && candidates === 1) return null;
    // Unique on both sides of the refresh at the same insertion site, even when new rows displace every neighbor.
    if (exactSite && want.uniqueAtSite && candidates === 1) return best.key;
    const requiredScore = sameBaseAddition ? 1 : Math.min(1, want.above.length + want.below.length);
    return best.score >= requiredScore ? best.key : null;
}

type ChangePlace = { base: string; lines: string[]; positions: number[]; above: string[]; below: string[] };
const isChangePlace = (v: unknown): v is ChangePlace => isRecord(v) && typeof v.base === "string"
    && isStringArray(v.lines) && v.lines.length > 0 && Array.isArray(v.positions) && v.positions.length === v.lines.length
    && v.positions.every(n => Number.isSafeInteger(n) && n >= 0) && isStringArray(v.above) && isStringArray(v.below);
const sameSequence = <T>(a: T[], b: T[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function changePlace(hunk: DiffHunk, base: string): ChangePlace | undefined {
    const lines: string[] = [], positions: number[] = [];
    let first = -1, last = -1;
    let old = oldBeforeHunk(hunk);
    for (const [i, row] of hunk.rows.entries()) {
        old = row.o ?? old;
        if (row.t === "ctx") continue;
        if (old === undefined) return undefined;
        if (first < 0) first = i;
        last = i;
        lines.push(rowLine(row));
        positions.push(old);
    }
    return first < 0 ? undefined : { base, lines, positions, above: placeAbove(hunk.rows, first), below: placeBelow(hunk.rows, last) };
}

function findChange(want: ChangePlace, hunks: DiffHunk[], base: string): string | null {
    const found = hunks.flatMap((hunk, h) => {
        const candidate = !hunk.gap && changePlace(hunk, base);
        if (!candidate || !sameSequence(want.lines, candidate.lines)) return [];
        const matches = want.base && base === want.base ? sameSequence(want.positions, candidate.positions)
            : (want.above.length || want.below.length) && sameSequence(want.above, candidate.above) && sameSequence(want.below, candidate.below);
        return matches ? [`h${h}`] : [];
    });
    return found.length === 1 ? found[0] : null;
}

// Where an element starts on screen while any of it shows in the main pane.
function visibleTop(main: HTMLElement, el: HTMLElement): number | null {
    if (typeof main.getBoundingClientRect !== "function" || typeof el.getBoundingClientRect !== "function") return null;
    const box = main.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.height && rect.bottom > box.top && rect.top < box.bottom ? rect.top : null;
}

function restoreAnchor(main: HTMLElement, anchor: ViewAnchor | null): void {
    if (!anchor || anchor.view !== renderedView) return;
    heldAnchor = null;
    const match = findAnchor(main, anchor);
    if (match) main.scrollTop += match.el.getBoundingClientRect().top - anchor.screenTop;
    if (!match?.exact) heldAnchor = { anchor, scrollTop: main.scrollTop };
}

// Puts the comment being written back where it was on screen, ahead of the reader's place; false when it is not showing.
function keepEditorInPlace(main: HTMLElement, focusKey: string | undefined, editorTop: number | null): boolean {
    if (!focusKey || editorTop === null) return false;
    const editor = main.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(focusKey)}"]`);
    if (!editor) return false;
    heldAnchor = null;
    main.scrollTop += editor.getBoundingClientRect().top - editorTop;
    return true;
}

// Selected text in the main pane, kept by the code line or message each end is in and the text offset there,
// since a redraw replaces the selected nodes.
type SelectionKey = { row?: RowKey; messageId?: string; header?: "who" | "avatar"; originalThreadId?: string; evidenceKey?: string };
type SelectionPoint = SelectionKey & { offset: number; atNodeStart: boolean };
type ViewSelection = { view: string; anchor: SelectionPoint; focus: SelectionPoint };

// The text that holds a selection end: a code line's code, or a message after its header, whose relative time changes.
function selectionText(main: HTMLElement, key: SelectionKey): { box: HTMLElement; skip: Element | null } | null {
    if (key.evidenceKey) {
        const box = main.querySelector<HTMLElement>(`.finding-evidence[data-history-key="${CSS.escape(key.evidenceKey)}"]`);
        return box ? { box, skip: null } : null;
    }
    if (key.originalThreadId) {
        const box = main.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(key.originalThreadId)}"] .original pre`);
        return box ? { box, skip: null } : null;
    }
    if (key.messageId) {
        const message = main.querySelector<HTMLElement>(`.msg[data-message-id="${CSS.escape(key.messageId)}"]`);
        if (key.header) {
            const box = message?.querySelector<HTMLElement>(`.msg-head .${key.header}`);
            return box ? { box, skip: null } : null;
        }
        const box = message;
        return box && { box, skip: box.querySelector(".msg-head") };
    }
    const match = key.row && findAnchor(main, { view: renderedView, screenTop: 0, row: key.row });
    const box = match?.exact && match.el instanceof HTMLTableRowElement ? match.el.cells[3] : null;
    return box ? { box, skip: null } : null;
}

function selectionPoint(main: HTMLElement, node: Node, offset: number): SelectionPoint | null {
    const el = node instanceof Element ? node : node.parentElement;
    const message = el?.closest<HTMLElement>(".msg[data-message-id]");
    const original = el?.closest<HTMLElement>(".original pre");
    const evidence = el?.closest<HTMLElement>(".finding-evidence[data-history-key]");
    const row = el?.closest<HTMLElement>(".file-section[data-file] tr.row");
    const header = message && el?.closest<HTMLElement>(".msg-head .who, .msg-head .avatar");
    const key: SelectionKey | null = message ? {
        messageId: message.dataset.messageId,
        ...(header ? { header: header.classList.contains("who") ? "who" : "avatar" } : {}),
    } : original ? { originalThreadId: original.closest<HTMLElement>("[data-thread-id]")?.dataset.threadId }
        : evidence ? { evidenceKey: evidence.dataset.historyKey }
        : row ? { row: rowKey(row) ?? undefined } : null;
    const box = header || message || original || evidence || (row instanceof HTMLTableRowElement ? row.cells[3] : null);
    const skip = message && !header ? message.querySelector(".msg-head") : null;
    if (!el || !key || !box || !main.contains(box) || !box.contains(el) || skip?.contains(el)) return null;
    const range = document.createRange();
    if (skip) range.setStartAfter(skip);
    else range.setStart(box, 0);
    range.setEnd(node, offset);
    return { ...key, offset: range.toString().length, atNodeStart: offset === 0 };
}

function captureSelection(main: HTMLElement): ViewSelection | null {
    const selection = typeof document.getSelection === "function" ? document.getSelection() : null;
    if (!selection?.rangeCount || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) return null;
    const anchor = selectionPoint(main, selection.anchorNode, selection.anchorOffset);
    const focus = anchor && selectionPoint(main, selection.focusNode, selection.focusOffset);
    return anchor && focus ? { view: renderedView, anchor, focus } : null;
}

function selectionNode(main: HTMLElement, point: SelectionPoint): { node: Node; offset: number } | null {
    const text = selectionText(main, point);
    if (!text) return null;
    const walker = document.createTreeWalker(text.box, NodeFilter.SHOW_TEXT);
    let left = point.offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (text.skip?.contains(node)) continue;
        const length = node.textContent?.length ?? 0;
        // A start at the next block must not become an end in the previous block, adding a selected newline.
        if (left < length || (left === length && !point.atNodeStart)) return { node, offset: left };
        left -= length;
    }
    return point.offset === 0 && !text.skip ? { node: text.box, offset: 0 } : null;
}

function restoreSelection(main: HTMLElement, saved: ViewSelection | null): void {
    if (!saved || saved.view !== renderedView) return;
    const anchor = selectionNode(main, saved.anchor);
    const focus = anchor && selectionNode(main, saved.focus);
    if (anchor && focus) document.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
}

type LinkFocus = { key: SelectionKey | null; href: string; text: string; index: number };
type ActionFocus = { tag: string; data: [string, string | undefined][] } | { link: LinkFocus };

function matchingFocusLinks(root: HTMLElement, link: Omit<LinkFocus, "index">): HTMLElement[] {
    const box = link.key ? selectionText(root, link.key)?.box : root;
    return box ? Array.from(box.querySelectorAll<HTMLElement>("a[href]"))
        .filter((el) => el.getAttribute("href") === link.href && el.textContent === link.text) : [];
}

function captureActionFocus(root: HTMLElement): ActionFocus | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) return null;
    if (active.dataset.action) return { tag: active.tagName, data: Object.entries(active.dataset) };
    const href = active.tagName === "A" ? active.getAttribute("href") : null;
    if (href === null) return null;
    const link = { key: selectionPoint(root, active, 0), href, text: active.textContent ?? "" };
    return { link: { ...link, index: matchingFocusLinks(root, link).indexOf(active) } };
}

function restoreActionFocus(root: HTMLElement, focus: ActionFocus | null): void {
    if (!focus) return;
    if ("link" in focus) {
        matchingFocusLinks(root, focus.link)[focus.link.index]?.focus({ preventScroll: true });
        return;
    }
    Array.from(root.querySelectorAll<HTMLElement>("[data-action]"))
        .find((el) => el.tagName === focus.tag && focus.data.every(([key, value]) => el.dataset[key] === value))
        ?.focus({ preventScroll: true });
}

// A background render follows an update the reader did not ask for, such as a new capture or loaded content;
// it leaves the main pane alone when its markup is unchanged.
function render(options: { background?: boolean } = {}) {
    const active = document.activeElement;
    const focusKey = active instanceof HTMLTextAreaElement ? active.dataset.composer : undefined;
    const selStart = active instanceof HTMLTextAreaElement ? active.selectionStart : null;
    const selEnd = active instanceof HTMLTextAreaElement ? active.selectionEnd : null;
    const selDirection = active instanceof HTMLTextAreaElement ? active.selectionDirection : undefined;
    // Keep keyboard focus on a swipe or opacity slider across background re-renders.
    const imageControl = active instanceof HTMLInputElement && active.dataset?.imageControl
        ? `input[data-image-control="${CSS.escape(active.dataset.imageControl)}"][data-path="${CSS.escape(active.dataset.path ?? "")}"]` : "";
    const main = $("#main");
    if (!main) return;
    const scroll = main.scrollTop;
    const anchor = captureAnchor(main);
    // The comment someone is writing stays at its place on screen when an update changes the view around it.
    const editorTop = options.background && focusKey && active instanceof HTMLTextAreaElement && main.contains(active)
        ? visibleTop(main, active) : null;
    const selection = focusKey || imageControl ? null : captureSelection(main);
    const actionFocus = captureActionFocus(main);
    renderTop(options.background);
    renderLoadStatus();
    renderBanner();
    renderSide(options.background);
    if (!renderMain(options.background)) {
        if (!keepEditorInPlace(main, focusKey, editorTop)) restoreAnchor(main, anchor);
        refreshDestinationPreviews();
        renderRuler();
        syncAgentActivityTimer();
        return;
    }
    refreshDestinationPreviews();
    const prefix = mainPrefixHtml();
    if (prefix) main.insertAdjacentHTML("afterbegin", prefix);
    renderedPrefix = prefix;
    paintImageDiffs();
    main.scrollTop = scroll;
    const view = JSON.stringify(state.view);
    if (anchor?.view !== view) heldAnchor = null;
    renderedView = view;
    if (!keepEditorInPlace(main, focusKey, editorTop)) restoreAnchor(main, anchor);
    restoreSelection(main, selection);
    renderRuler();
    syncAgentActivityTimer();
    restoreActionFocus(main, actionFocus);
    if (imageControl) document.querySelector<HTMLElement>(imageControl)?.focus({ preventScroll: true });
    if (focusKey) {
        const el = document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(focusKey)}"]`);
        if (el) {
            el.focus({ preventScroll: true });
            if (selStart != null) el.setSelectionRange(selStart, selEnd, selDirection);
        }
    }
}

function reviewSettingsMenuHtml(): string {
    const settings = [];
    if (state.settings) settings.push(`<button data-action="configure">Manual review settings</button>`);
    if (state.agentReviewAvailable) settings.push(`<button data-action="agent-review-configure">Agent review settings</button>`);
    return settings.length
        ? `<details class="review-settings-menu"><summary title="Configure review settings">Settings</summary><div class="review-settings-options" role="group" aria-label="Review settings">${settings.join("")}</div></details>`
        : "";
}

function prLink(pr: PullRequest, className: string, label: string, title: string): string {
    return `<a class="pill pr-link ${className}" href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer" data-external-link title="${esc(title)}">${esc(label)}</a>`;
}

function completedLabel(pr: PullRequest): string {
    return `Completed · PR #${pr.number} merged${pr.baseRefName ? ` into ${pr.baseRefName}` : ""}${pr.mergedAt ? ` · ${ago(pr.mergedAt)}` : ""}`;
}

const mergedTitle = (pr: PullRequest) =>
    `Pull request #${pr.number} merged${pr.mergedAt ? ` ${new Date(pr.mergedAt).toLocaleString()}` : ""}. Open it in the browser.`;

// A failed lookup keeps the last known pull request but never reports a completion it did not observe.
function pullRequestPills(r: Review, scope: ReviewScope): { heading: string; localWork: string | null } {
    const completion = r.completions?.at(-1)?.pullRequest ?? null;
    const pr = state.pullRequest;
    const status = state.pullRequestStatus;
    const error = status?.error ?? null;
    const checked = status?.checkedAt ? `Last successful check: ${new Date(status.checkedAt).toLocaleString()}.` : "No successful check yet.";
    const staleTitle = `Could not check the pull request on GitHub: ${error ?? ""} ${checked}`;
    const heading: string[] = [];
    if (completion) heading.push(prLink(completion, "pr-completed", completedLabel(completion), mergedTitle(completion)));
    const current = pr && pr.number !== completion?.number ? pr : null;
    if (current && error) {
        heading.push(prLink(current, "pr-stale warn", `PR #${current.number} · status may be stale`, `Last known state: ${current.state}. ${staleTitle}`));
    } else if (current?.state === "open") {
        heading.push(prLink(current, "pr-open", `PR #${current.number} · Awaiting merge`, `Pull request #${current.number} is open and has not merged yet. Open it in the browser.`));
    } else if (current?.state === "merged") {
        heading.push(prLink(current, "pr-completed", completedLabel(current), mergedTitle(current)));
    } else if (current) {
        heading.push(prLink(current, "pr-closed", `PR #${current.number} closed without merging`, `Pull request #${current.number} was closed without merging. This review stays active.`));
    } else if (error) {
        heading.push(`<span class="pill ${completion ? "warn" : "muted"} pr-stale" title="${esc(staleTitle)}">${completion ? "PR status may be stale" : "PR status unknown"}</span>`);
    }

    let localWork: string | null = null;
    const open = pr?.state === "open" && pr.number !== completion?.number ? pr : null;
    const delivered = open ? null : completion ?? (pr?.state === "merged" ? pr : null);
    const reference = open ?? delivered;
    if (scope === "all" && reference) {
        const commits = pr?.number === reference.number ? status?.commitsAfterHead ?? null : null;
        const uncommitted = r.git?.uncommittedFiles ?? 0;
        const counts = [
            commits ? `${commits} ${commits === 1 ? "commit" : "commits"}` : "",
            uncommitted ? `${uncommitted} uncommitted` : "",
        ].filter(Boolean).join(" · ");
        const title = open
            ? `Local work that pull request #${open.number} does not contain yet. All changes shows the pull request together with this work.`
            : `Work added after pull request #${reference.number}. It stays active in All changes.`;
        localWork = counts ? `<span class="pill warn local-work" title="${esc(title)}">${open ? "Not in" : "After"} PR #${reference.number}: ${counts}</span>` : "";
    }
    return { heading: heading.join(""), localWork };
}

let renderedTop = "";

function renderTop(background = false) {
    const r = state.review;
    if (!r) return;
    const top = requiredElement("#top");
    const actionFocus = captureActionFocus(top);
    const previousSettingsMenu = top.querySelector<HTMLDetailsElement>(".review-settings-menu");
    const active = document.activeElement;
    const activeInSettingsMenu = active instanceof HTMLElement && previousSettingsMenu?.contains(active);
    const activeParallelismBadge = active instanceof HTMLElement && active.dataset.action === "configure-parallelism";
    const settingsMenuWasOpen = previousSettingsMenu?.open ?? false;
    const focusedSettingsSummary = activeInSettingsMenu && active === previousSettingsMenu?.querySelector("summary");
    const focusedSettingsAction = activeInSettingsMenu && active instanceof HTMLElement ? active.dataset.action : undefined;
    const toggleFocused = active instanceof HTMLElement && top.contains(active) && active.dataset.action === "agent-activity-toggle";
    const rev = r.revisions.find((x) => x.revisionId === r.currentRevisionId);
    const git: Partial<ReviewGit> = r.git ?? {};
    const scope = scopeOf(r);
    const deliveries = r.threads.flatMap(t => t.messages.map(m => m.delivery));
    const queued = deliveries.filter(d => d?.state === "queued").length;
    const processing = deliveries.filter(d => d?.state === "processing");
    const ready = processing.filter(d => d?.parallelPhase === "ready").length;
    const applying = processing.filter(d => d?.parallelPhase === "applying").length;
    const limit = state.settings ? commentConcurrencyLimit(state.settings) : 1;
    const running = processing.length - ready - applying;
    const counts = queued || processing.length
        ? ` · comments: ${queued} queued · ${running} running${ready ? ` · ${ready} waiting to apply` : ""}${applying ? ` · ${applying} applying` : ""}`
        : "";
    // The host reports the owning conversation as busy even when it is handling something other than these comments.
    const commentsActive = running || ready || applying;
    const branch = `<span class="pill mono" title="HEAD ${esc(git.headCommit ?? "")}">${esc(r.branch ?? "?")}</span>`;
    const prStatus = pullRequestPills(r, scope);
    const separated = scope === "all" && git.delivered?.separation === "separated";
    const parts = [
        `<section class="change-context" role="group" aria-label="Change context">`,
        `<div class="change-context-heading"><span class="title">${esc(scope === "pending" ? r.title.replace(/ \(pending changes\)$/, "") : r.title)}</span>${branch}`,
        separated ? `<span class="muted">vs</span><span class="pill mono" title="Showing work after pull request #${git.delivered!.pullRequestNumber}'s head ${esc(git.baseCommit ?? "")}. Its delivered changes are in Review history.">PR #${git.delivered!.pullRequestNumber} head</span>`
            : scope === "all" ? `<span class="muted">vs</span><span class="pill mono" title="merge-base ${esc(git.baseCommit ?? "")}">${esc(r.base)}</span>`
            : `<span class="muted">uncommitted changes only</span>`,
        rev ? `<span class="pill" title="Revision captured ${esc(rev.createdAt)}">${esc(rev.revisionId)} · ${rev.files} files · ${lineStatHtml(rev.additions, rev.deletions)}</span>` : "",
        prStatus.heading,
        `</div><div class="change-context-details">`,
    ];
    if (scope === "all") {
        if (git.upstream) {
            const { ahead, behind, name } = git.upstream;
            const countsUnavailable = ahead === null || behind === null;
            const countLabel = countsUnavailable ? "↑? ↓?" : `↑${ahead} ↓${behind}`;
            const hasChanges = !countsUnavailable && (ahead !== 0 || behind !== 0);
            parts.push(`<span class="pill${countsUnavailable || hasChanges ? " warn" : ""}" title="${esc(name)}">${countLabel}</span>`);
        } else if (git.branch) parts.push(`<span class="pill warn">no upstream</span>`);
        if (prStatus.localWork !== null) parts.push(prStatus.localWork);
        else if (git.uncommittedFiles) parts.push(`<span class="pill warn" title="Diff includes working-tree changes">${git.uncommittedFiles} uncommitted</span>`);
        if (git.delivered?.separation === "unavailable") {
            parts.push(`<span class="pill warn" title="The head commit of pull request #${git.delivered.pullRequestNumber} is not in this clone, so All changes still includes what it delivered. Fetch the pull request head, then Refresh.">Delivered changes not separated</span>`);
        }
    }
    if (limit > 1) parts.push(`<button type="button" class="pill" data-action="configure-parallelism" aria-haspopup="dialog" title="Change how many comments are analyzed together in this repository">Parallelism: ${limit}</button>`);
    if (state.connection === "lost") parts.push(`<span class="pill warn" title="If this persists, reopen the canvas">disconnected</span>`);
    else if (commentsActive) parts.push(`<span class="pill busy"><span class="dot"></span>Copilot working${counts}</span>`);
    else if (state.busy === true) parts.push(`<span class="pill busy" title="${queued ? "Copilot is finishing other work in this conversation. Queued comments start when it picks them up." : "Copilot is working in this conversation."}"><span class="dot"></span>Copilot busy${counts}</span>`);
    else if (state.busy === false || queued) parts.push(`<span class="pill"><span class="dot muted"></span>Copilot idle${counts}</span>`);
    parts.push(`<span class="spacer"></span>`);
    const lastRun = r.agentReviews?.at(-1);
    if (lastRun?.state === "failed") {
        parts.push(`<button type="button" class="pill warn" data-action="nav" data-view="agent-comments" title="See the failed run in Agent reviews">Last review failed · ${esc(lastRun.revisionId)}</button>`);
    }
    parts.push(`${agentReviewButtonHtml()}${reviewSettingsMenuHtml()}<button data-action="refresh" title="Re-read the working tree">Refresh</button></div></section>`);

    const drafts = draftMessages().length;
    const controls = [];
    if (drafts) controls.push(`<span class="feedback-draft-count">${drafts} draft ${drafts === 1 ? "comment" : "comments"}</span>`);
    if (drafts) controls.push(`<button class="primary" data-action="submit-review" title="Send every draft comment to Copilot together, as one review"${state.submitting ? " disabled>Submitting…" : `>Submit review (${drafts})`}</button>`);
    if (controls.length) parts.push(`<div class="review-controls">${controls.join("")}</div>`);
    const markup = parts.join("");
    if (background && markup === renderedTop) {
        renderAgentActivity();
        return;
    }
    top.innerHTML = markup;
    renderedTop = markup;
    renderAgentActivity();
    restoreActionFocus(top, actionFocus);
    if (toggleFocused) $('#top .agent-review-launch')?.focus();
    const settingsMenu = top.querySelector<HTMLDetailsElement>(".review-settings-menu");
    if (activeParallelismBadge) {
        const badge = top.querySelector<HTMLButtonElement>('[data-action="configure-parallelism"]');
        if (badge) badge.focus();
        else settingsMenu?.querySelector<HTMLElement>("summary")?.focus();
    }
    if (!settingsMenu) return;
    settingsMenu.open = settingsMenuWasOpen;
    if (activeInSettingsMenu) {
        if (focusedSettingsSummary || !settingsMenuWasOpen)
            settingsMenu.querySelector<HTMLElement>("summary")?.focus();
        else if (focusedSettingsAction)
            settingsMenu.querySelector<HTMLElement>(`[data-action="${focusedSettingsAction}"]`)?.focus();
    }
}

// ---------- Repository settings: first-use banner, per-review delivery question, and Configure dialog ----------

function learningBannerHtml(): string {
    const s = state.settings;
    if (!s || s.configured || s.dismissed) return "";
    return `<div class="banner-row"><span class="banner-text"><strong>Auto-save learned rules is ${s.autoSaveLearnedRules ? "on" : "off"} for ${esc(s.repoName)}.</strong> When enabled, Self-Review writes reusable rules to instruction files and shows where each was saved.</span>`
        + `<span class="banner-actions"><button data-action="learning-set" data-enabled="true" class="primary">${s.autoSaveLearnedRules ? "Keep auto-save on" : "Enable auto-save"}</button><button data-action="learning-set" data-enabled="false">Save manually</button>`
        + `<button class="link" data-action="learning-dismiss" title="Hide this notice without changing the setting.">Dismiss</button></span></div>`;
}

// Shown while an ask-mode review is undecided; until then the server holds new comments as drafts.
function deliveryBannerHtml(): string {
    if (!state.settings || !state.review || deliveryRepoMode() !== "ask" || deliveryMode()) return "";
    const drafts = draftMessages().length;
    const waiting = drafts ? `${drafts} draft ${drafts === 1 ? "comment is" : "comments are"} waiting.` : "Until you choose, new comments wait as drafts.";
    const choice = (mode: Exclude<DeliveryMode, "ask">, label: string) => `<button data-action="delivery-choose" data-mode="${mode}" title="${esc(DELIVERY[mode].hint)}">${label}</button>`;
    return `<div class="banner-row"><span class="banner-text"><strong>How should Copilot receive your comments on this review?</strong> Send each one as you post it, or batch them and submit the review when you are done. ${waiting}</span>`
        + `<span class="banner-actions">${choice("immediate", "Send each now")}${choice("batch", "Batch into a review")}</span></div>`;
}

function bannerHtml(): string {
    return learningBannerHtml() + deliveryBannerHtml();
}

function renderBanner(): void {
    const el = $("#banner");
    const html = bannerHtml();
    if (!el) return;
    el.hidden = !html;
    el.innerHTML = html;
}

function choicesHtml<M extends string>(name: string, modes: readonly M[], table: Record<M, { label: string; hint: string }>, selected: M): string {
    return modes.map((mode) => `<label class="choice"><input type="radio" name="${name}" value="${mode}"${selected === mode ? " checked" : ""}>`
        + `<span><span class="choice-title">${esc(table[mode].label)}</span><span class="choice-hint">${esc(table[mode].hint)}</span></span></label>`).join("");
}

function dialogHtml(): string {
    const d = state.dialog;
    if (!d) return "";
    if (d.type === "agent-review") return agentReviewDialogHtml(d);
    return `<div class="modal-backdrop" data-action="dialog-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-desc">`
        + `<h2 id="dialog-title">Review settings</h2>`
        + `<p id="dialog-desc" class="muted">Settings for ${esc(state.settings?.repoName ?? "this repository")}. They are stored on this machine only and never committed.</p>`
        + `<fieldset class="choices"><legend>Guidelines</legend><label><input type="checkbox" name="autoSaveLearnedRules"${d.autoSaveLearnedRules ? " checked" : ""}> Auto-save learned rules</label><p>When off, review and save proposed guidelines yourself.</p></fieldset>`
        + `<fieldset class="choices instruction-mappings"><legend>Repository instruction destinations</legend>`
        + `<p class="muted">Map a repository-relative path prefix to the folder that contains its .github instructions. The longest matching prefix wins; an empty prefix is the repository-root default. These mappings are per-user and shared across clones and worktrees.</p>`
        + (d.instructionMappings.length ? d.instructionMappings.map((mapping, index) => `<div class="instruction-mapping" data-mapping-index="${index}">`
            + `<label>Path prefix <input name="mapping-prefix" data-index="${index}" value="${esc(mapping.pathPrefix)}" placeholder="(repository root)"></label>`
            + `<label>Instruction root <input name="mapping-root" data-index="${index}" value="${esc(mapping.instructionRoot)}" placeholder="(repository root)"></label>`
            + `<label><input type="checkbox" name="mapping-split" data-index="${index}"${mapping.splitLanguageSpecific ? " checked" : ""}> Split language-specific rules into scoped files</label>`
            + `<button data-action="mapping-remove" data-index="${index}">Remove mapping</button></div>`).join("")
            : `<p class="muted">No mappings yet. Repository rules remain proposals until a destination is configured.</p>`)
        + `<button data-action="mapping-add">Add destination mapping</button></fieldset>`
        + `<fieldset class="choices"><legend>Send comments to Copilot</legend>${choicesHtml("delivery", DELIVERY_MODES, DELIVERY, d.delivery)}</fieldset>`
        + `<fieldset class="choices"><legend>Comment processing</legend><label>Concurrent comments <select name="commentConcurrency" aria-describedby="comment-concurrency-hint">${
            COMMENT_CONCURRENCIES.map(n => `<option value="${n}"${n === d.commentConcurrency ? " selected" : ""}>${n === 1 ? "1 (serial)" : n === DEFAULT_COMMENT_CONCURRENCY ? `${n} (default)` : n}</option>`).join("")
        }</select></label><p id="comment-concurrency-hint">2–4 comments can be analyzed together in this checkout. Only the coordinator edits, one change at a time. Follow-ups in the same thread wait their turn.</p></fieldset>`
        + (d.error ? `<div class="modal-error" role="alert">${esc(d.error)}</div>` : "")
        + `<div class="modal-actions"><button data-action="dialog-cancel"${d.saving ? " disabled" : ""}>Cancel</button>`
        + `<button class="primary" data-action="dialog-save"${d.saving ? " disabled" : ""}>${d.saving ? "Saving…" : "Save"}</button></div>`
        + `</div></div>`;
}

function focusIn(selector: string): void {
    const target = $(selector);
    const closedMenu = target?.closest("details:not([open])");
    (closedMenu?.querySelector?.("summary") ?? target)?.focus?.();
}

// The dialog is rendered on its own so re-renders of the page never disturb its focus or radio state.
function renderDialog() {
    const active = document.activeElement instanceof HTMLElement && document.activeElement.closest("#dialog") ? document.activeElement : null;
    const key = active instanceof HTMLInputElement && active.name ? `[name="${active.name}"]${active.type === "checkbox" ? `[value="${CSS.escape(active.value)}"]` : ""}`
        : active instanceof HTMLSelectElement && active.name ? `[name="${active.name}"]`
        : active instanceof HTMLTextAreaElement && active.name ? `[name="${active.name}"]`
        : active?.dataset?.action ? `[data-action="${active.dataset.action}"]` : null;
    const selection = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
        ? [active.selectionStart, active.selectionEnd] as const : null;
    const dialog = $("#dialog");
    if (!dialog) return;
    if (state.dialog) closeAgentActivity(false);
    dialog.innerHTML = dialogHtml();
    for (const id of ["#top", "#banner", "#layout", "#review-status-slot"]) {
        const el = $(id);
        if (el) el.inert = Boolean(state.dialog);
    }
    const restored = key ? document.querySelector<HTMLElement>(`#dialog ${key}`) : null;
    if (restored && !("disabled" in restored && restored.disabled)) {
        restored.focus();
        if (selection && selection[0] !== null
            && (restored instanceof HTMLTextAreaElement || (restored instanceof HTMLInputElement && restored.type === "text"))) {
            restored.setSelectionRange(...selection);
        }
    }
}

function openConfigure(opener: ConfigureDialog["opener"] = "configure") {
    if (!state.settings || state.dialog) return;
    const mappings = state.settings.instructionMappings.map((mapping) => ({ ...mapping }));
    state.dialog = {
        type: "configure", opener, autoSaveLearnedRules: autoSaveLearnedRules(), delivery: deliveryRepoMode(),
        commentConcurrency: commentConcurrencyLimit(state.settings),
        originalInstructionMappings: mappings.map((mapping) => ({ ...mapping })),
        instructionMappings: mappings,
        saving: false, error: "",
    };
    renderDialog();
    focusIn(opener === "configure-parallelism" ? '#dialog select[name="commentConcurrency"]' : '#dialog input[name="autoSaveLearnedRules"]');
}

function closeConfigure() {
    if (!state.dialog || state.dialog.saving) return;
    const opener = state.dialog.type === "agent-review" ? state.dialog.opener ?? "agent-review" : state.dialog.opener;
    state.dialog = null;
    renderDialog();
    const returnTo = opener === "configure-parallelism" && (!state.settings || commentConcurrencyLimit(state.settings) <= 1) ? "configure" : opener;
    focusIn(`[data-action="${returnTo}"]`);
}

function reviewSkillsSectionHtml(d: AgentReviewDialog): string {
    const disabled = d.saving || d.skillsLoading;
    const names = d.skillNames ?? [];
    const rows = (d.skillCatalog?.skills ?? []).map((skill) => {
        const source = `${skill.upstream.repository}/blob/${skill.upstream.release}/${skill.upstream.path}`;
        return `<label class="choice skill-choice"><input type="checkbox" name="review-skill" value="${esc(skill.name)}"${names.includes(skill.name) ? " checked" : ""}${disabled ? " disabled" : ""}>`
            + `<span><span class="skill-group-name">${esc(skill.title)}</span> <code>${esc(skill.name)}</code>${skill.role === "ponytail" ? " - simplification findings (simplify or both focus)" : " - review guidance"}`
            + `<span class="choice-hint">${esc(skill.summary)}<br>Bundled with Self-Review: unmodified snapshot of <a href="${esc(source)}" target="_blank" rel="noopener noreferrer">${esc(skill.upstream.repository.replace("https://github.com/", ""))} ${esc(skill.upstream.release)}</a> (file commit ${esc(skill.upstream.fileCommit.slice(0, 7))}). License: ${esc(skill.license.spdx)}.`
            + `${skill.attribution ? `<br>${esc(skill.attribution)}` : ""}</span></span></label>`;
    }).join("");
    return `<fieldset class="choices review-skills-section"><legend>Review skills</legend>`
        + `<p class="muted">These skills ship with Self-Review and are on by default. Their full text is given to every reviewer in the run. Uncheck any you do not want; nothing is installed or downloaded.</p>`
        + (d.skillsLoading && !d.skillCatalog ? `<p class="muted" role="status">Loading bundled skills...</p>` : "")
        + rows
        + (d.skillsError ? `<div class="modal-error" role="alert">${esc(d.skillsError)}</div><button data-action="review-skills-refresh"${disabled ? " disabled" : ""}>Retry</button>` : "")
        + (state.agentReviewSettingsAvailable ? `<label class="choice"><input type="checkbox" name="review-skill-defaults"${d.saveSkillDefaults ? " checked" : ""}${disabled || !d.skillCatalog ? " disabled" : ""}><span>Save these skill choices as my defaults across repositories</span></label>` : "")
        + `<p class="muted">Unchecked choices apply to this review until you save them as defaults. Third-party notices and license texts are in the extension's bundled-skills folder.</p></fieldset>`;
}

async function refreshReviewSkills(): Promise<void> {
    const d = state.dialog;
    if (d?.type !== "agent-review" || d.saving || d.skillsLoading) return;
    d.skillsLoading = true;
    d.skillsError = "";
    renderDialog();
    try {
        const firstLoad = !d.skillCatalog;
        const catalog = parseSkillCatalog(await api("GET", "review-skills"));
        if (state.dialog !== d) return;
        d.skillCatalog = catalog;
        if (firstLoad && d.skillNames === undefined) {
            d.skillNames = [...catalog.selected];
        }
    } catch (err: unknown) {
        d.skillsError = errorMessage(err);
    } finally {
        d.skillsLoading = false;
        if (state.dialog === d) {
            renderDialog();
            if (!document.activeElement?.closest?.("#dialog")) focusIn(d.skillsError ? '#dialog [data-action="review-skills-refresh"]' : '#dialog [data-action="review-tab"][aria-selected="true"]');
        }
    }
}

function reviewTabsHtml(d: AgentReviewDialog): string {
    const tab = (id: "general" | "skills", label: string) => `<button role="tab" id="review-tab-${id}" class="review-tab" data-action="review-tab" data-tab="${id}" aria-controls="review-panel-${id}" aria-selected="${d.tab === id}">${label}</button>`;
    return `<div class="review-tabs" role="tablist" aria-label="Review settings sections">${tab("general", "General")}${tab("skills", "Review skills")}</div>`;
}

function agentReviewDialogHtml(d: AgentReviewDialog): string {
    const options = [["review", "Review issues"], ["simplify", "Simplification"], ["both", "Review and simplification"]];
    return `<div class="modal-backdrop" data-action="dialog-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-desc">`
        + (d.settingsOnly
            ? `<h2 id="dialog-title">Agent review settings</h2><p id="dialog-desc">Configure reviewers, focus, guidance, and review skills. Saving never starts a review; use Run agentic review in the Agent reviews view.</p>`
            : `<h2 id="dialog-title">Agentic review</h2><p id="dialog-desc">Review ${esc(d.revisionId)} (${esc(d.scope)}). Selected models review independently, discuss, and vote. Only unanimous findings are published. Reviewer and child discussion calls may consume credits. Choose below whether the coding session may apply fixes.</p>`)
        + reviewTabsHtml(d)
        + `<div role="tabpanel" id="review-panel-general" aria-labelledby="review-tab-general"${d.tab === "general" ? "" : " hidden"}>`
        + `<label class="review-field">Reviewers (two to four model IDs, comma-separated)<input name="review-models" value="${esc(d.models)}" maxlength="483" autocomplete="off"${d.saving ? " disabled" : ""}></label>`
        + `<p class="muted">Use exact model IDs available in your Copilot session, or copilot-fusion to run Copilot Fusion in a child session that reports back later. An unavailable reviewer is reported as a failure, never silently replaced.</p>`
        + `<label class="review-field"><span id="review-focus-label">Focus</span><select name="review-focus" aria-labelledby="review-focus-label"${d.saving ? " disabled" : ""}>${options.map(([value, label]) => `<option value="${value}"${d.focus === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>`
        + `<label class="review-field">After the review: automatic fixes<select name="review-triage"${d.saving ? " disabled" : ""}>${TRIAGE_MODES.map(mode => `<option value="${mode}"${d.triageMode === mode ? " selected" : ""}>${esc(FIX_POLICY_LABELS[mode])}</option>`).join("")}</select></label>`
        + `<label class="review-field">Where reviewers work<select name="review-transport"${d.saving ? " disabled" : ""}>${[["sessions", "Review sub-sessions: a root, one per model, and a consensus session"], ["background", "Background agents in this conversation"]].map(([value, label]) => `<option value="${value}"${d.transport === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>`
        + (d.transport === "sessions" ? `<label class="choice"><input type="checkbox" name="review-keep-sessions"${d.keepSessions ? " checked" : ""}${d.saving ? " disabled" : ""}><span>Keep the review sub-sessions afterwards for inspection</span></label>` : "")
        + `<label class="review-field">Goal, spec, or review guidance (optional)<textarea name="review-intent" maxlength="4000" rows="3" placeholder="Acceptance criteria, a spec reference, or focused review guidance"${d.saving ? " disabled" : ""}>${esc(d.intent)}</textarea></label>`
        + `<p class="muted">The coordinating agent checks findings against the code, baseline, and relevant callers or tests before reporting them. Missing evidence is reported, not treated as a pass.</p>`
        + (state.agentReviewSettingsAvailable
            ? `<fieldset class="choices"><legend>User defaults for all repositories</legend>`
                + `<label class="choice"><input type="checkbox" name="review-save-defaults"${d.saveDefaults ? " checked" : ""}${d.saving ? " disabled" : ""}><span>Save these models, focus, guidance, and fix policy as my defaults</span></label>`
                + `<label class="choice"><input type="checkbox" name="review-skip-dialog"${d.skipDialog ? " checked" : ""}${d.saving || !d.saveDefaults ? " disabled" : ""}><span>Run with saved defaults without asking again</span></label>`
                + `<p class="muted">Each click on Run authorizes the review and the selected follow-up. Nothing runs on save or when opening a canvas. Saved guidance applies across repositories; avoid repository-specific instructions.</p></fieldset>` : "")
        + `</div><div role="tabpanel" id="review-panel-skills" aria-labelledby="review-tab-skills"${d.tab === "skills" ? "" : " hidden"}>`
        + (state.reviewSkillsAvailable ? reviewSkillsSectionHtml(d) : `<p class="muted" role="status">Bundled review skills are unavailable in this build. Reviews run with the built-in guidance.</p>`)
        + `</div>`
        + (d.error ? `<div class="modal-error" role="alert">${esc(d.error)}</div>` : "")
        + `<div class="modal-actions"><button data-action="dialog-cancel"${d.saving ? " disabled" : ""}>Cancel</button>`
        + (state.agentReviewSettingsAvailable ? `<button${d.settingsOnly ? ' class="primary"' : ""} data-action="agent-review-save-defaults"${d.saving || d.skillsLoading || !(d.saveDefaults || d.saveSkillDefaults) ? " disabled" : ""}>Save defaults</button>` : "")
        + (d.settingsOnly && state.reviewSkillsAvailable ? `<button data-action="agent-review-apply-skills"${d.saving || d.skillsLoading || !d.skillCatalog ? " disabled" : ""}>Apply for this review</button>` : "")
        + (d.settingsOnly ? "" : `<button class="primary" data-action="agent-review-start"${d.saving || d.skillsLoading ? " disabled" : ""}>${d.saving ? "Please wait..." : "Run review"}</button>`)
        + `</div></div></div>`;
}

function openAgentReview(opener = "agent-review"): void {
    if (!state.agentReviewAvailable || !state.review || state.dialog) return;
    const revisionId = state.review.currentRevisionId;
    const last = state.review.agentReviews?.at(-1);
    const defaults = state.agentReviewSettings;
    state.dialog = {
        type: "agent-review", reviewId: state.review.reviewId, revisionId,
        scope: scopeLabel(scopeOf(state.review)), models: (defaults?.models ?? last?.models ?? state.agentReviewSuggestedModels).join(", "),
        focus: defaults?.focus ?? (isReviewFocus(last?.focus) ? last.focus : "review"), intent: defaults?.intent ?? "", saving: false,
        skillNames: state.skillOverrides.get(state.review.reviewId) ?? defaults?.skillNames,
        triageMode: defaults ? defaults.triageMode ?? "off" : "auto",
        transport: defaults?.transport ?? "sessions", keepSessions: defaults?.keepSessions ?? true,
        skillCatalog: null, skillsLoading: false, skillsError: "", saveSkillDefaults: false, tab: "general",
        saveDefaults: Boolean(defaults), skipDialog: defaults?.skipDialog ?? false, opener, settingsOnly: opener === "agent-review-configure", error: state.agentReviewSettingsError,
    };
    renderDialog();
    focusIn('#dialog input[name="review-models"]');
    if (state.reviewSkillsAvailable) refreshReviewSkills().catch((err: unknown) => toast(errorMessage(err), true));
}

function agentReviewOptions(d: AgentReviewDialog): import("../../types/contracts.js").AgentReviewOptions {
    return { models: d.models.split(",").map((m) => m.trim()), focus: d.focus, intent: d.intent, triageMode: d.triageMode,
        transport: d.transport, ...(d.transport === "sessions" ? { keepSessions: d.keepSessions } : {}),
        ...(d.skillNames !== undefined ? { skillNames: d.skillNames } : {}) };
}

async function saveAgentReviewDefaults(d: AgentReviewDialog): Promise<void> {
    const { skillNames: _skillNames, ...options } = agentReviewOptions(d);
    state.agentReviewSettings = await settingsApi.updateAgentReview({ ...options, skipDialog: d.skipDialog });
    state.agentReviewSettingsError = "";
}

async function startAgentReview(saveOnly = false): Promise<void> {
    const d = state.dialog;
    if (d?.type !== "agent-review" || d.saving || (d.settingsOnly && !saveOnly)) return;
    d.saving = true;
    d.error = "";
    renderDialog();
    try {
        if (!saveOnly && (d.reviewId !== state.review?.reviewId || d.revisionId !== state.review?.currentRevisionId)) {
            throw new Error("The review scope changed or revision is stale. Close this dialog and try again.");
        }
        if (saveOnly && !d.saveDefaults && !d.saveSkillDefaults) throw new Error("Select Save these models, focus, and guidance, or save skill choices, first.");
        if (d.saveDefaults) await saveAgentReviewDefaults(d);
        if (d.saveSkillDefaults) {
            if (d.reviewId !== state.review?.reviewId) throw new Error("The review changed. Close this dialog and try again.");
            await api("POST", "review-skills", { names: d.skillNames ?? [], saveDefaults: true });
        }
        if (d.skillCatalog && d.skillNames !== undefined) state.skillOverrides.set(d.reviewId, [...d.skillNames]);
        if (!saveOnly) {
            if (d.reviewId !== state.review?.reviewId || d.revisionId !== state.review?.currentRevisionId) {
                throw new Error("The review scope changed or revision is stale. Close this dialog and try again.");
            }
            await api("POST", "agent-reviews", { ...agentReviewOptions(d), revisionId: d.revisionId });
        }
        state.dialog = null;
        renderDialog();
        focusIn('[data-action="agent-review"]');
        await loadState();
        toast(saveOnly ? "User defaults saved. No review was started." : "Review requested. Model results will appear as suggestions.");
    } catch (err: unknown) {
        d.saving = false;
        d.error = errorMessage(err);
        if (state.dialog === d) renderDialog();
        await loadState().catch((loadError: unknown) => toast(errorMessage(loadError), true));
    }
}

function applyReviewSkills(): void {
    const d = state.dialog;
    if (d?.type !== "agent-review" || d.saving || !d.skillCatalog) return;
    if (d.reviewId !== state.review?.reviewId) {
        d.error = "The review changed. Close this dialog and try again.";
        renderDialog();
        return;
    }
    state.skillOverrides.set(d.reviewId, [...(d.skillNames ?? [])]);
    state.dialog = null;
    renderDialog();
    focusIn('[data-action="agent-review-configure"]');
    toast("Review skills applied to this review only. Defaults are unchanged and no review was started.");
}

async function runAgentReview(): Promise<void> {
    if (!state.agentReviewAvailable || !state.review || state.dialog || state.startingReview
        || state.review.agentReviews?.some(isActiveAgentRun)) return;
    if (!state.agentReviewSettings?.skipDialog || state.agentReviewSettings.models.length < 2 || state.agentReviewSettingsError) {
        openAgentReview();
        return;
    }
    const reviewId = state.review.reviewId;
    const revisionId = state.review.currentRevisionId;
    state.startingReview = true;
    renderTop();
    try {
        await loadState();
        if (state.review?.reviewId !== reviewId || state.review.currentRevisionId !== revisionId) {
            toast("The review scope or revision changed. Confirm the current review before starting.");
            return;
        }
        if (!state.agentReviewSettings?.skipDialog || state.agentReviewSettings.models.length < 2 || state.agentReviewSettingsError) {
            openAgentReview();
            return;
        }
        const skillNames = state.skillOverrides.get(reviewId);
        await api("POST", "agent-reviews", { useDefaults: true, oneClick: true, revisionId, ...(skillNames !== undefined ? { skillNames } : {}) });
        toast("Review requested with your saved defaults.");
    } finally {
        state.startingReview = false;
        renderTop();
        render();
        await loadState();
    }
}

const currentAgentReviews = (): AgentReviewsView | null => state.review ? agentReviewsView(state.review, hasDraftReply) : null;

// One run at a time: a summary strip, a per-model table, findings grouped by merge priority with an inline detail,
// simplifications, and a collapsed review log. agentRunView decides every figure; this only renders it.
function agentCommentsView(context: ThreadViewContext = threadViewContext("agent-comments")): string {
    const review = state.review;
    if (!review) return "";
    const page = agentRunView(review, agentRunState, hasDraftReply);
    const orphans = page.reviews.orphans
        ? `<h3>Other agent comments</h3><p class="muted">Findings from runs that are no longer recorded.</p>`
            + agentRunCommentsHtml(page.reviews.orphans, `agent-closed-orphans:${review.reviewId}`, context)
        : "";
    const body = page.detail ? agentRunHtml(page.detail, context)
        : page.reviews.runs.length ? "" : `<p class="muted">No agentic review has run yet.</p>`;
    return `<h2>Agent reviews</h2>${body}${orphans}`;
}

const agentRunButton = (label: string, action: string, value: string, pressed: boolean | null, extra = "") =>
    `<button type="button" data-action="agent-run-${action}" data-value="${esc(value)}"${pressed === null ? "" : ` aria-pressed="${pressed}"`}${extra}>${esc(label)}</button>`;

function agentRunChip(d: AgentRunDetail, model: string, verb = "Proposed by"): string {
    const info = d.models.find((m) => m.model === model);
    return `<span class="ar-chip" data-m="${info?.index ?? -1}" title="${esc(`${verb} ${model}`)}">${esc(model)}</span>`;
}

function agentRunTagsHtml(f: RunFinding): string {
    const tag = (text: string, title: string, attrs = "") => `<span class="ar-tag"${attrs} title="${esc(title)}">${esc(text)}</span>`;
    const confidence = f.confidence === "unknown" ? f.assessmentLabel
        : `${f.confidence[0]!.toUpperCase()}${f.confidence.slice(1)} confidence${f.voters ? ` · ${f.agree}/${f.voters} agree` : ""}`;
    return tag(f.category, `Category: ${f.category}`)
        + (f.criticality ? tag(`Criticality: ${CRITICALITY_LABELS[f.criticality]}`, f.criticalityNote, ` data-criticality="${esc(f.criticality)}"`) : "")
        + (f.estimate ? tag(f.estimate.label, f.estimate.detail, ` data-estimate`) : "")
        + (f.approval.state === "outdated" ? tag("Refresh required", f.approval.reason) : "")
        + (f.approval.state === "revalidate" ? tag(`Recheck · ${f.revision}`, f.approval.reason, ` data-outdated`) : "")
        + tag(confidence, f.confidenceNote, f.confidence === "unknown" ? "" : ` data-level="${f.confidence}"`);
}

function agentRunHtml(d: AgentRunDetail, context: ThreadViewContext): string {
    const picker = `<label class="ar-run-picker">Review <select data-agent-run aria-label="Review run">`
        + d.runs.map((r) => `<option value="${esc(r.id)}"${r.id === d.run.runId ? " selected" : ""}>${esc(r.label)}</option>`).join("")
        + `</select></label>`;
    const rerunDisabled = !state.agentReviewAvailable || state.startingReview || Boolean(state.review?.agentReviews?.some(isActiveAgentRun));
    const rerunTitle = rerunDisabled
        ? "Another agentic review must finish before this review can be rerun."
        : `Optional: review the current code (${d.rerunRevisionId}). This ${d.run.revisionId} report and its approvals stay; each finding is rechecked against current code before it is applied.`;
    const rerun = d.rerunRevisionId
        ? `<button class="ar-rerun" data-action="agent-review" title="${esc(rerunTitle)}"${rerunDisabled ? " disabled" : ""}>Rerun on ${esc(d.rerunRevisionId)}</button>`
        : "";
    return `<section class="ar-run ar-dense" data-run="${esc(d.run.runId)}"><div class="ar-run-toolbar">${picker}${rerun}</div>`
        + agentRunHeadHtml(d) + agentRunModelsHtml(d, agentRunState.model, {
            escape: esc,
            formatDuration,
            formatCredits,
            modelActivity: (model) => modelActivity(d.run, model),
            sessionRoleActivity: (role) => sessionRoleActivity(d.run, role),
        }) + agentRunFindingsHtml(d, context) + agentRunSimplificationsHtml(d, context) + agentRunLogHtml(d)
        + `</section>`;
}

function agentRunHeadHtml(d: AgentRunDetail): string {
    const { run, selectedRun: { cost, countLabel, countTitle, durationMs } } = d;
    const stop = d.stopping
        ? `<button class="ar-stop" data-action="agent-review-stop" data-run="${esc(run.runId)}" title="Retry the stop request if the run remains stopping.">Retry stop request</button>`
        : d.active ? `<button class="ar-stop" data-action="agent-review-stop" data-run="${esc(run.runId)}" title="Stop this review and wait for its reviewers to finish before starting another.">Stop review</button>` : "";
    return `<section class="ar-dense-head" aria-label="Review summary">`
        + `<strong class="ar-run-state" data-state="${esc(d.status.state)}">${esc(d.status.label)}</strong>`
        + `<span class="ar-pill" title="${esc(countTitle)}">${esc(countLabel)}</span>`
        + d.severityCounts.map((s) => `<span class="ar-sevcount" data-severity="${esc(s.severity)}" title="Findings with this merge priority after consensus">${s.count} ${esc(s.label)}</span>`).join("")
        + (d.criticalityCounts.length
            ? `<span class="ar-critcounts" title="Consequence if left unfixed: the median reviewer rating. Separate from merge priority and confidence.">Criticality: `
                + d.criticalityCounts.map((c) => `<span data-criticality="${esc(c.level ?? "unrated")}">${c.count} ${esc(c.level ? CRITICALITY_LABELS[c.level] : "not rated")}</span>`).join(" · ")
                + `</span>`
            : "")
        + (d.hasSimplification ? `<span title="${esc(d.reduction.detail)}">Simplification: ${esc(d.reduction.label)}</span>` : "")
        + `<span title="${esc(cost.detail)}">${esc(cost.label)}${cost.amount === null ? "" : `: ${esc(formatCredits(cost.amount))}`}</span>`
        + (durationMs !== null || d.complete ? `<span title="Wall-clock time from the request until the run finished">Duration: ${durationMs === null ? "unknown" : esc(formatDuration(durationMs))}</span>` : "")
        + stop + `</section>`
        + (run.error ? `<p class="err">${esc(run.error)}</p>` : "")
        + agentReviewDecisionsHtml(d.decisions)
        + agentNextStepHtml(d);
}

// For open findings of a finished run: why nothing was applied, what can be done now, and how to make it automatic.
function agentNextStepHtml(d: AgentRunDetail): string {
    const step = d.nextStep;
    if (!step) return "";
    const apply = step.ready.length
        ? `<button class="primary" data-action="agent-apply-findings" data-run="${esc(d.run.runId)}"${state.approving.size ? " disabled" : ""} `
            + `title="Approve these findings and check their current context before fixing them. Findings consensus skipped or you rated not useful are left out; approve those one by one.">${step.recheck.length ? "Recheck &amp; apply" : "Apply"} ${esc(countOf(step.ready.length, "finding"))}</button>`
        : "";
    const settings = state.agentReviewSettings;
    const always = !state.agentReviewSettingsAvailable ? ""
        : settings?.triageMode === "auto" ? `<span class="ar-next-note">Automatic fixes are on for new reviews.</span>`
        : settings?.triageMode === "required" ? `<span class="ar-next-note">New reviews automatically apply Required and Critical fixes only.</span>`
        : `<button data-action="${settings ? "agent-auto-apply" : "agent-review-configure"}" title="${settings
            ? "Save “Apply all eligible findings” as your default for new reviews. This review is unchanged."
            : "Choose what happens after a review, including applying consensus fixes automatically."}">${settings ? "Always apply all eligible findings" : "Set up automatic fixes…"}</button>`;
    return `<section class="ar-next" data-kind="${step.kind}" aria-label="Next step"><strong>Next step · ${esc(countOf(step.open, "open finding"))}</strong>`
        + `<p>${esc(step.reason)}</p>${apply || always ? `<div class="ar-next-actions">${apply}${always}</div>` : ""}</section>`;
}

function agentRunFindingsHtml(d: AgentRunDetail, context: ThreadViewContext): string {
    const s = agentRunState;
    if (!d.findings.length) {
        const text = d.complete ? "Consensus published no findings."
            : d.active ? "Findings appear after the reviewers report, discuss and vote."
            : "This run ended before publishing findings. No findings does not mean no problems.";
        return `<section class="ar-dense-findings" aria-label="Findings"><p class="ar-empty">${text}</p></section>`;
    }
    const filters = `<div class="ar-filters"><nav aria-label="Finding filters">`
        + agentRunButton(`All · ${d.findings.length}`, "filter", "all", s.filter === "all")
        + agentRunButton(`To address · ${d.open}`, "filter", "open", s.filter === "open")
        + agentRunButton(`Addressed · ${d.reported}`, "filter", "reported", s.filter === "reported") + `</nav>`
        + (s.model ? `<span>By ${esc(s.model)} ${agentRunButton("Clear", "model", "", null)}</span>` : "")
        + `<span class="ar-subtle">${d.filtered.length} shown</span></div>`;
    const row = (f: RunFinding) => {
        const selected = f.id === d.selected?.id;
        return `<button type="button" class="ar-issue${selected ? " is-selected" : ""}" data-action="agent-run-select" data-value="${esc(f.id)}" aria-expanded="${selected}">`
            + `<span class="ar-issue-top"><span class="ar-tags">${agentRunTagsHtml(f)}${f.contributors.map((m) => agentRunChip(d, m)).join("")}`
            + (hasDraftReply(f.id) ? `<span class="ar-tag">Unposted reply</span>` : "") + `</span>`
            + `<span class="ar-disposition" title="${esc(f.dispositionNote)}">${esc(f.disposition)}</span></span>`
            + `<strong class="ar-issue-title">${inline(f.title, false)}</strong><span class="ar-path">${esc(f.location)}</span></button>`
            + (selected ? agentFindingDetailHtml(d, f, context) : "");
    };
    const groups = d.severityGroups.map((g) => `<section class="ar-sev-group" data-severity="${esc(g.severity)}"><h3 title="Merge priority: whether this needs to be addressed before merge">${esc(g.label)} · ${g.entries.length}</h3>`
        + g.entries.map(row).join("") + `</section>`).join("");
    const empty = `<div class="ar-empty"><p>${s.filter === "open" ? "No outstanding findings match." : "No findings match."}</p>`
        + agentRunButton("Show all findings", "reset", "", null) + `</div>`;
    return `<section class="ar-dense-findings" aria-label="Findings">${filters}${d.filtered.length ? groups : empty}</section>`;
}

const EVIDENCE_LABELS = [["source", "Source / requirement"], ["baseline", "Baseline comparison"], ["validation", "Validation / limits"]] as const;

function agentFindingDetailHtml(d: AgentRunDetail, f: RunFinding, context: ThreadViewContext): string {
    const t = f.thread;
    const view = threadView(t, context);
    const finding = t.agentReview!;
    const triage = finding.triage;
    const discussion = view.messages.slice(1).filter((message) => message.message !== f.resolution);
    const jump = t.anchor?.path
        ? ` · <button class="link" data-action="jump" data-thread="${esc(f.id)}" title="${esc(`Show ${f.location} in the diff`)}">Show in the diff</button>` : "";
    const code = `<section class="ar-code"><h4>${esc(f.codeLabel)} <span>${esc(f.revision)}${jump}</span></h4>`
        + (f.code ? `<pre tabindex="0" aria-label="Code at reviewed revision"><code>${esc(f.code)}</code></pre>`
            + (f.codeTruncated ? `<p class="ar-subtle">First 24 saved lines shown.</p>` : "")
            : `<p class="ar-subtle">No code excerpt was saved for this finding.</p>`) + `</section>`;
    const fix = `<section class="ar-fix"><h4>Outcome</h4>`
        + (f.resolution ? md(f.resolution.body) + (f.resolution.verification
            ? `<details data-history-key="${esc(`ar-checks:${f.id}`)}"><summary>Verification reported</summary>${md(f.resolution.verification)}</details>`
            : `<p class="ar-subtle">No verification notes accompanied this report.</p>`)
            : `<p>No implementation or recheck outcome is recorded.${triage?.decision === "fix" ? " Marked for fixing, not yet reported addressed." : ""}</p>`)
        + `</section>`;
    const evidence = `<details class="ar-audit" data-history-key="${esc(`ar-evidence:${f.id}`)}"><summary>Evidence & attribution</summary>`
        + (f.criticality ? "" : `<p><span class="ar-tag" data-criticality="unrated" title="${esc(f.criticalityNote)}">Criticality: Not rated</span></p>`)
        + `<p>Originally proposed by ${f.contributors.length ? f.contributors.map((m) => agentRunChip(d, m)).join(" ") : "an unrecorded reviewer"}.</p>`
        + (finding.evidence ? `<dl>${EVIDENCE_LABELS.map(([key, label]) => `<dt>${label}</dt><dd>${typeof finding.evidence?.[key] === "string" ? md(finding.evidence[key]) : "Not recorded"}</dd>`).join("")}</dl>` : "")
        + (finding.votes ?? []).map((vote) => `<details><summary>${esc(vote.model)} · ${esc(VOTE_LABELS[vote.decision] ?? vote.decision)}`
            + (vote.severity ? ` · ${esc(FINDING_SEVERITIES[vote.severity] ?? vote.severity)}` : "")
            + (vote.criticality ? ` · criticality: ${esc(CRITICALITY_LABELS[vote.criticality])}` : vote.criticality === null ? " · criticality not rated" : "")
            + `</summary><p>${esc(vote.rationale)}</p>${vote.discussion ? `<p>${esc(vote.discussion)}</p>` : ""}</details>`).join("")
        + `</details>`;
    // The row above already shows the tags, status, title and location, so the detail starts with the rest of the problem.
    return `<section class="ar-detail" data-thread-id="${esc(f.id)}" aria-label="Finding detail">`
        + (f.problem ? `<section><h4>Problem</h4>${md(f.problem)}</section>` : "") + code + fix
        + (view.triage ? `<p class="review-summary"><strong>Child discussion · ${esc(view.triage.label)}</strong>: ${esc(view.triage.reason)}</p>` : "")
        + findingActionsHtml(view) + evidence
        + (discussion.length ? `<section class="ar-discussion"><h4>Discussion</h4>${discussion.map(messageHtml).join("")}</section>` : "")
        + composerHtml(replyKey(f.id), { placeholder: "Reply…" }, view.composer)
        + `</section>`;
}

// One reviewer's wording of a proposal. Grouped proposals name each reviewer, because consensus may merge different remedies.
function agentRunProposalHtml(d: AgentRunDetail, p: ModelProposal, named: boolean): string {
    return (named ? `<p class="ar-proposal">${agentRunChip(d, p.model)} ${esc(p.title)}</p>` : "")
        + `<h4>Expected benefit</h4>${md(p.body)}`
        + (p.evidence ? `<details><summary>Evidence</summary>${EVIDENCE_LABELS.map(([key, label]) => p.evidence?.[key] ? `<h4>${label}</h4>${md(p.evidence[key])}` : "").join("")}</details>` : "");
}

function agentRunSimplificationsHtml(d: AgentRunDetail, context: ThreadViewContext): string {
    if (!d.hasSimplification) return "";
    const reduction = `<p class="ar-subtle">${esc(d.reduction.label)}. ${esc(d.reduction.detail)}</p>`;
    if (d.run.unifiedSimplification) {
        const items = d.simplificationFindings;
        return `<section class="ar-dense-simplify" aria-label="Simplification"><h3>Simplification · ${items.length ? `${items.length} agreed` : "none agreed"}</h3>${reduction}`
            + (items.length ? `<ul class="ar-simplify-list">` + items.map((f) => `<li>`
                + `<button type="button" class="link" data-action="agent-run-show" data-value="${esc(f.id)}" title="Show this finding">${inline(f.title, false)}</button>`
                + ` <span class="ar-tag" data-estimate title="${esc(f.estimate!.detail)}">${esc(f.estimate!.label)}</span>`
                + f.contributors.map((m) => agentRunChip(d, m)).join("") + `</li>`).join("") + `</ul>`
                : `<p class="ar-subtle">${esc(d.simplificationEmpty)}</p>`)
            + `</section>`;
    }
    const items = d.selectedRun.simplifications;
    const unvoted = d.unvotedSimplifications;
    const report = d.selectedRun.report;
    const summary = d.opportunityCount ? `${d.opportunityCount} agreed` : d.selectedRun.ponytailOutcome ?? "No result";
    return `<section class="ar-dense-simplify" aria-label="Simplification"><h3>Simplification · ${esc(summary)}</h3>${reduction}`
        + (items.length ? items.map((s) => `<details class="ar-opportunity" data-history-key="${esc(`ar-pony:${d.run.runId}:${s.key}`)}"><summary>`
            + `<span class="ar-severity">${s.threadId ? "Agreed" : "Not published"}</span> ${esc(s.title)} ${s.reporters.map((m) => agentRunChip(d, m)).join("")}</summary>`
            + (s.contributions.length ? s.contributions.map((p) => agentRunProposalHtml(d, p, s.contributions.length > 1)).join("")
                : `<p class="ar-subtle">Proposal text unavailable.</p>`)
            + s.votes.map((vote) => `<p><strong>${esc(vote.model)} · ${esc(VOTE_LABELS[vote.decision] ?? vote.decision)}</strong> ${esc(vote.rationale)}</p>`).join("")
            + `</details>`).join("")
            : `<p class="ar-subtle">${esc(d.simplificationEmpty)}</p>`)
        + (unvoted.length ? `<details class="ar-opportunity" data-history-key="${esc(`ar-pony:${d.run.runId}:unvoted`)}">`
            + `<summary>Reported, not voted · ${unvoted.length} proposal${unvoted.length === 1 ? "" : "s"}</summary>`
            + unvoted.map((p) => agentRunProposalHtml(d, p, true)).join("") + `</details>` : "")
        + (report ? `<h4 class="ar-report-head">Simplification report</h4>${threadHtml(report, {
            ...context,
            showLocationThreadIds: context.showLocationThreadIds.filter((id) => id !== report.threadId),
        })}` : "")
        + `</section>`;
}

// Supporting records, collapsed by default: what each reviewer covered, what consensus dropped, the setup and definitions.
function agentRunLogHtml(d: AgentRunDetail): string {
    const { run } = d;
    const coverage = d.models.map((m) => `<details data-history-key="${esc(`ar-coverage:${run.runId}:${m.model}`)}">`
        + `<summary>${esc(m.model)} · Coverage & verification${m.failed ? " · failed" : ""}</summary>${md(m.summary)}</details>`).join("");
    const unpublished = d.selectedRun.unpublished;
    const dropped = unpublished.length
        ? `<details data-history-key="${esc(`ar-unpublished:${run.runId}`)}"><summary>Not published · ${countOf(unpublished.length, "finding")}</summary>`
            + unpublished.map((s) => `<details data-history-key="${esc(`ar-unpublished:${run.runId}:${s.key}`)}"><summary>${esc(s.title)}</summary>`
                + (s.location ? `<p class="ar-path">${esc(s.location)}</p>` : "") + md(s.body)
                + `<p class="ar-subtle">Proposed by ${s.reporters.map((m) => agentRunChip(d, m)).join(" ") || "an unrecorded reviewer"}</p>`
                + s.votes.map((vote) => `<p><strong>${esc(vote.model)} · ${esc(VOTE_LABELS[vote.decision] ?? vote.decision)}</strong> ${esc(vote.rationale)}</p>`).join("")
                + `</details>`).join("")
            + `</details>`
        : "";
    const definitions = `<details data-history-key="${esc(`ar-definitions:${run.runId}`)}"><summary>Column and badge definitions</summary>`
        + `<p><strong>Useful</strong> shows useful kept findings / all kept findings, including unrated findings. Your vote overrides fix/skip from the discussion. `
        + `The bar shows useful, not useful, not rated and not kept, as shares of proposals; hover for the counts. <strong>Simplifications</strong> counts agreed simplifications this model proposed. `
        + `The consensus row summarizes proposals, distinct issues and kept findings. Each finding names the models that proposed it.</p>`
        + `<p><strong>Criticality</strong> rates the consequence if the finding is real and left unfixed: <strong>Critical</strong> for security exposure, data loss or corruption; <strong>High</strong> for a core workflow broken or silently wrong; <strong>Medium</strong> for a wrong result or disrupted workflow with a workaround; <strong>Low</strong> for minor friction or upkeep. `
        + `It is the median of the reviewers' ratings, using the less critical level for an even split. If any rating is missing or unknown, the finding is not rated. Findings are sorted by criticality within each merge priority. `
        + `<strong>Required / Optional</strong> is merge priority. <strong>Confidence</strong> is derived from the assessment and agreement, not the size of the consequence.</p>`
        + `<p>Vote-only findings were proposed by other reviewers. Expand the count to see which findings this reviewer voted to publish. Shared findings count once in the run total. Tokens are not recorded.</p>`
        + `<p>${d.findings.length} published; ${d.open} open; ${d.resolved} resolved; ${d.reported} fix reports, ${d.reportWithChecks} with verification notes. Ratings: ${esc(d.ratingSource)}. A reported fix is not an independently verified one.</p>`
        + `</details>`;
    return `<details class="ar-log" data-history-key="${esc(`ar-log:${run.runId}`)}"><summary>Review log · coverage, unpublished findings, setup and definitions</summary>`
        + coverage + dropped + agentReviewSetupHtml(run) + definitions + `</details>`;
}

// Applies a page choice, re-renders, and keeps focus on the control that made it (or, for Show, the finding it opened).
function updateAgentRun(action: string, value: string): void {
    const s = agentRunState;
    const previousModel = s.model;
    // Expanding or collapsing a finding keeps its row where it was clicked, even when another finding above it collapses.
    const rowSelector = action === "select" ? `.ar-issue[data-value="${CSS.escape(value)}"]` : "";
    const rowTop = rowSelector ? document.querySelector(rowSelector)?.getBoundingClientRect().top : undefined;
    if (action === "run") {
        s.runId = value;
        s.selected = s.model = "";
        s.filter = "all";
    } else if (action === "filter" && isAgentRunFilter(value)) {
        s.filter = value;
        s.selected = "";
    } else if (action === "reset") {
        s.filter = "all";
        s.model = s.selected = "";
    } else if (action === "select") {
        s.selected = s.selected === value ? "" : value;
    } else if (action === "show") {
        s.filter = "all";
        s.model = "";
        s.selected = value;
    } else if (action === "model") {
        setAgentRunModel(s, value);
    } else {
        return;
    }
    renderMain();
    const main = $("#main");
    const row = rowTop === undefined ? null : document.querySelector(rowSelector);
    if (main && row && rowTop !== undefined) main.scrollTop += row.getBoundingClientRect().top - rowTop;
    // A clicked row keeps focus, so it stays visible and toggles again from the keyboard; Tab continues into its detail.
    const selector = action === "select" ? rowSelector
        : action === "show" ? ".ar-detail"
        : action === "run" ? "[data-agent-run]"
        : action === "model" ? `.ar-model-btn[aria-label="Filter findings by ${CSS.escape(value || previousModel)}"]`
        : '.ar-filters [aria-pressed="true"]';
    const focus = document.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(".ar-filters, .ar-dense-findings");
    if (focus) {
        if (!focus.matches("button, select")) focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
        if (action !== "run" && !row) focus.scrollIntoView({ block: "nearest" });
    }
    if (action === "run") main?.scrollTo({ top: 0 });
}

// Open findings first, then the resolved and closed ones in a fold that remembers being opened.
function agentRunCommentsHtml(comments: AgentCommentsView, key: string, context: ThreadViewContext): string {
    const closed = comments.closed.length
        ? `<details class="agent-review-closed" data-history-key="${esc(key)}" data-default-open="${comments.closedExpanded}"${comments.closedExpanded ? " open" : ""}>`
            + `<summary>${countOf(comments.closed.length, "resolved or closed comment")}</summary>`
            + comments.closed.map((thread) => threadHtml(thread, context)).join("")
            + `</details>`
        : "";
    return comments.open.map((thread) => threadHtml(thread, context)).join("") + closed;
}

function agentReviewButtonHtml(): string {
    const review = state.review;
    if (!review || !state.agentReviewAvailable) return "";
    const running = review.agentReviews?.some(isActiveAgentRun);
    const defaults = state.agentReviewSettings;
    const hint = defaults?.skipDialog
        ? `Run with saved defaults: ${defaults.models.join(", ")} (${defaults.focus}). ${FIX_POLICY_LABELS[defaults.triageMode ?? "off"]}. Review and discussion calls may consume credits.`
        : "Choose the models and what happens after the review, then run it. Review, discussion and voting calls may consume credits.";
    if (running) {
        const stopping = review.agentReviews?.some((run) => run.state === "stopping");
        return `<button class="primary agent-review-launch" data-action="agent-activity-toggle" aria-expanded="${state.agentActivityOpen}" aria-controls="agent-activity-panel" aria-haspopup="dialog" title="${stopping ? "A stop request is in progress. Another review can start when all reviewers have stopped." : "Show what each model is doing. A new review can start when this one finishes."}">${stopping ? "Stopping agentic review…" : "Agentic review running"}</button>`;
    }
    return `<button class="primary agent-review-launch" data-action="agent-review" title="${esc(hint)}"${state.startingReview ? " disabled" : ""}>${state.startingReview ? "Queuing review..." : "Run agentic review"}</button>`;
}

// ---------- Agentic review activity ----------

const FUSION_MODEL = "copilot-fusion";
const MODEL_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.75 9.4 6.6l4.85 1.4L9.4 9.4 8 14.25 6.6 9.4 1.75 8 6.6 6.6Z" fill="currentColor"/></svg>`;
const CHILD_SESSION_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="5.25" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.25 3.25v-.5c0-.55.45-1 1-1h7c.55 0 1 .45 1 1v7c0 .55-.45 1-1 1h-.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
const CLOSE_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

type AgentActivityPhase = "queued" | "reviewing" | "reported" | "stopping" | "completed" | "failed" | "incomplete";
// One status per model, shared by the activity panel and the Agent reviews page so both describe a run the same way.
// A status carries no duration; reviewerTime shows it separately where it is known.
type AgentActivity = { phase: AgentActivityPhase; status: string; detail: string };

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function formatDuration(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function timeOf(iso: string | null | undefined): number | null {
    const time = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(time) ? time : null;
}

function durationBetween(from: string | null | undefined, to: string | null | undefined): string {
    const start = timeOf(from);
    const end = timeOf(to);
    return start === null || end === null || end < start ? "" : formatDuration(end - start);
}

type RowTime = { time: string; title: string };

const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0);

// A sub-session's time comes from its own log: how long it worked on the messages it handled, without idle waits.
// A reviewer's first message is its review; later messages are the discussion and the vote.
function sessionTime(run: AgentReviewRun, id: string | undefined, role: SessionUsage["role"]): RowTime | null {
    const requests = id ? run.sessionUsage?.[id]?.requestMs : undefined;
    if (!requests?.length) return null;
    const soFar = isActiveAgentRun(run) ? " so far" : "";
    if (role === "reviewer") {
        const [review = 0, ...later] = requests;
        const parts = [`review ${formatDuration(review)}`, ...(later.length ? [`discussion and voting ${formatDuration(sumOf(later))}`] : [])];
        return { time: formatDuration(sumOf(requests)), title: `Working time in this reviewer's sub-session${soFar}: ${parts.join(" · ")}. Idle time is not counted.` };
    }
    return { time: formatDuration(sumOf(requests)), title: `Working time in the ${role} sub-session${soFar}, across ${countOf(requests.length, "message")} it handled. Idle time is not counted.` };
}

// Direct runs start every reviewer when the run is recorded. Other conversation-mediated runs can wait in a queue
// first, so their per-model time is not known. Sub-session runs show a reviewer's time once it reports.
function reviewerTime(run: AgentReviewRun, model: string): RowTime | null {
    const finishedAt = run.results.find((x) => x.model === model)?.finishedAt;
    if (run.transport === "sessions") {
        if (!finishedAt && isActiveAgentRun(run)) return null;
        const logged = sessionTime(run, run.sessions?.reviewers[model], "reviewer");
        if (logged) return logged;
        const time = durationBetween(run.launches?.[`reviewer:${model}`]?.startedAt, finishedAt);
        return time ? { time, title: "Time from starting this reviewer's sub-session to its report. Discussion and voting are not included." } : null;
    }
    const time = run.workers ? durationBetween(run.createdAt, finishedAt) : "";
    return time ? { time, title: "Time from the run start to this model's report. Discussion and voting are not timed per model." } : null;
}

function rowTimeHtml(time: RowTime | null): string {
    return time ? `<span class="agent-activity-time" title="${esc(time.title)}">${esc(time.time)}</span>` : "";
}

function reviewerUsageHtml(run: AgentReviewRun, model: string): string {
    return usageHtml(run, run.reviewerUsage?.[model], "reviewer", "Reported AI-credit usage across review, discussion, and voting.");
}

function usageHtml(run: AgentReviewRun, usage: ReviewerUsage | undefined, subject: string, completeTitle: string): string {
    if (!usage) return isActiveAgentRun(run) ? "" : `<span class="agent-activity-cost" title="AI-credit usage was not recorded for this ${subject}.">AI credits unavailable</span>`;
    if (usage.status === "unavailable" || usage.totalNanoAiu === undefined) {
        return `<span class="agent-activity-cost" title="The host did not report AI-credit usage for this ${subject}.">AI credits unavailable</span>`;
    }
    const amount = formatCredits(usage.totalNanoAiu);
    const partial = usage.status === "partial";
    const title = partial ? "Reported subtotal; at least one call did not report AI-credit usage." : completeTitle;
    return `<span class="agent-activity-cost" title="${title}">${amount} AI credits${partial ? " (partial)" : ""}</span>`;
}

function formatCredits(nanoAiu: number): string {
    return new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 }).format(nanoAiu / 1_000_000_000);
}

type SessionRole = "root" | "consensus";
function sessionRoleActivity(run: AgentReviewRun, role: SessionRole): AgentActivity {
    const id = run.sessions?.[role];
    const active = isActiveAgentRun(run);
    if (run.state === "stopping" && (id || role === "root")) {
        return { phase: "stopping", status: "Stopping…", detail: role === "root"
            ? "Waiting for the root to archive the review sub-sessions and confirm the stop."
            : "Waiting for this sub-session to be archived." };
    }
    if (run.state === "stopping") return { phase: "incomplete", status: "Not started", detail: "The run is stopping, so consensus will not start." };
    if (role === "root") {
        if (id) return active ? { phase: "reviewing", status: "Coordinating", detail: "Starts the reviewer and consensus sub-sessions and records their results." }
            : { phase: "completed", status: "Finished", detail: "Coordinated the reviewer and consensus sub-sessions." };
        return active ? { phase: "queued", status: "Starting", detail: "Waiting for the root review sub-session to join this run." }
            : { phase: "incomplete", status: "Not started", detail: "The root review sub-session never joined this run." };
    }
    if (id) return active ? { phase: "reviewing", status: "Discussing and voting", detail: "Groups the reviewers' findings, runs the discussion and votes, and decides fix, skip, or ask." }
        : { phase: run.state === "completed" ? "completed" : "incomplete", status: run.state === "completed" ? "Finished" : "Ended", detail: "Ran the discussion and votes for this run." };
    return active ? { phase: "queued", status: "Waiting for reviewers", detail: "Starts after every reviewer reports." }
        : { phase: "incomplete", status: "Not started", detail: "The run ended before consensus started." };
}

function sessionRoleRowHtml(run: AgentReviewRun, role: SessionRole): string {
    const activity = sessionRoleActivity(run, role);
    const id = run.sessions?.[role];
    const label = role === "root" ? "Root" : "Consensus";
    const header = `<span class="agent-activity-icon">${CHILD_SESSION_ICON}</span>`
        + `<span class="agent-activity-label" title="${esc(`${label} sub-session`)}">${label}<span class="muted"> (sub-session)</span></span>`
        + `<span class="agent-activity-status" title="${esc(activity.detail)}">${esc(activity.status)}</span>`
        + (isActiveAgentRun(run) ? "" : rowTimeHtml(sessionTime(run, id, role)))
        + (id ? usageHtml(run, run.sessionUsage?.[id], `${role} sub-session`, `Reported AI-credit usage for the ${role} sub-session.`) : "");
    return `<li class="agent-activity-row" data-phase="${activity.phase}" data-run="${esc(run.runId)}" data-role="${role}">`
        + header + `</li>`;
}

function agentRunRowsHtml(run: AgentReviewRun, row: (model: string) => string): string {
    if (run.transport !== "sessions") return run.models.map(row).join("");
    return sessionRoleRowHtml(run, "root") + run.models.map(row).join("") + sessionRoleRowHtml(run, "consensus");
}

function reportedAt(result: AgentReviewResult): string {
    const time = timeOf(result.finishedAt);
    return time === null ? "" : ` at ${new Date(time).toLocaleTimeString()}`;
}

function shortError(error: string): string {
    const line = error.trim().split(/\r?\n/, 1)[0] ?? "";
    return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function isFailedResult(result: AgentReviewResult): boolean {
    return result.state === "failed" || Boolean(result.error);
}

// A consensus run stays active after every model reports while the models discuss and vote on the candidates.
function isAgentRunDiscussing(run: AgentReviewRun): boolean {
    return run.protocol === "consensus-v1" && isActiveAgentRun(run) && run.models.length > 0
        && run.models.every((model) => run.results.some((result) => result.model === model && !isFailedResult(result)));
}

function modelActivity(run: AgentReviewRun, model: string): AgentActivity {
    const result = run.results.find((x) => x.model === model);
    const fusion = model === FUSION_MODEL ? " Copilot Fusion runs in a coordinated child session." : "";
    if (run.state === "stopping") {
        return { phase: "stopping", status: "Stopping…", detail: "Waiting for all reviewers to stop. Another review cannot start yet." };
    }
    if (!result) {
        if (run.transport === "sessions" && isActiveAgentRun(run)) {
            if (!run.sessions?.root) return { phase: "queued", status: "Queued", detail: "Waiting for the root review sub-session to start this reviewer." };
            return run.sessions.reviewers[model]
                ? { phase: "reviewing", status: "Reviewing", detail: "Reviewing in its own sub-session. No report has been saved yet." }
                : { phase: "queued", status: "Starting", detail: "The root sub-session is starting this reviewer's sub-session." };
        }
        if (run.workers && isActiveAgentRun(run)) {
            return run.workers[model]
                ? { phase: "reviewing", status: "Running", detail: "The host started this background reviewer. No report has been saved yet." }
                : { phase: "queued", status: "Starting", detail: "Waiting for the host to acknowledge this reviewer." };
        }
        if (run.state === "sending" || run.state === "queued") {
            return { phase: "queued", status: "Queued", detail: `Queued. The review was requested and no reviewer has opened the diff yet.${fusion}` };
        }
        if (isActiveAgentRun(run)) {
            return {
                phase: "reviewing", status: "Reviewing",
                detail: `Awaiting result${model === FUSION_MODEL ? " from the Copilot Fusion child session" : ""}. Start times are recorded per run, not per model.`,
            };
        }
        if (run.state === "stopped") {
            return run.transportState === "withdrawn"
                ? { phase: "incomplete", status: "Not started", detail: "The review request was withdrawn before dispatch." }
                : { phase: "incomplete", status: "Stopped", detail: "The review was stopped without a saved report from this model." };
        }
        return {
            phase: "incomplete", status: "No report saved",
            detail: `No result was reported before the run ${run.state === "closed" ? "was closed" : "ended"}.${run.error ? ` ${run.error}` : ""}`,
        };
    }
    const at = reportedAt(result);
    if (isFailedResult(result)) {
        const error = result.error?.trim() || "No error details were reported.";
        return { phase: "failed", status: `Failed (${shortError(error)})`, detail: `Failed${at}: ${error}` };
    }
    const consensus = run.protocol === "consensus-v1";
    if (consensus && run.state !== "completed") {
        const reported = result.candidates?.length ?? result.threadIds.length;
        if (isActiveAgentRun(run)) {
            const blocked = run.results.some(isFailedResult);
            return {
                phase: "reported", status: `Report ready · ${countOf(reported, "finding")} · ${blocked ? "consensus blocked" : "awaiting consensus"}`,
                detail: `Reported ${countOf(reported, "candidate finding")}${at}. Findings are published only after every model reports and the discussion and vote finish.`,
            };
        }
        return {
            phase: "incomplete", status: `Not published · ${countOf(reported, "finding")}`,
            detail: `Reported ${countOf(reported, "candidate finding")}${at}. They were not published because the run ended before discussion and voting finished.`,
        };
    }
    if (consensus && run.consensus) {
        const supported = run.consensus.filter((group) => group.kind === "finding"
            && group.votes.some((vote) => vote.model === model)
            && group.votes.length === run.models.length && group.votes.every((vote) => vote.decision === "agree")).length;
        return { phase: "completed", status: `Completed · ${supported} supported`,
            detail: `Voted to publish ${countOf(supported, "finding")} that reached unanimous agreement.${at ? ` Reported${at}.` : ""}` };
    }
    const published = result.threadIds.length;
    return {
        phase: "completed", status: `Completed · ${published} published`,
        detail: consensus
            ? `Contributed to ${countOf(published, "published finding")}. No vote record is available.${at ? ` Reported${at}.` : ""}`
            : `Published ${countOf(published, "finding")}${at}.`,
    };
}

function updateElapsedLabels(): void {
    const now = Date.now();
    document.querySelectorAll<HTMLElement>("[data-elapsed-since]").forEach((label) => {
        const start = timeOf(label.dataset.elapsedSince);
        const text = start === null ? "" : formatDuration(now - start);
        if (text && label.textContent !== text) label.textContent = text;
    });
}

// The panel opens from the running button, so it only has something to show while a run is active.
function agentActivityRuns(review: Review | null = state.review): AgentReviewRun[] {
    return (review?.agentReviews ?? []).filter(isActiveAgentRun);
}

function agentRunSummary(run: AgentReviewRun): string {
    if (run.state === "stopping") return `Stopping · waiting for ${run.transport === "sessions" ? "the review sub-sessions" : "reviewers"} to stop`;
    if (run.transport === "sessions" && !run.sessions?.root) return "Active · starting the root sub-session";
    if (run.workers && run.state === "sending") return "Active · starting reviewers";
    if (run.state === "sending" || run.state === "queued") return "Active · queued";
    if (isAgentRunDiscussing(run)) {
        if (run.transport === "sessions") return `Active · all ${run.models.length} reported · ${run.sessions?.consensus ? "consensus sub-session discussing and voting" : "starting consensus"}`;
        return `Active · all ${run.models.length} reported · discussing and voting`;
    }
    const reported = run.models.filter((model) => run.results.some((result) => result.model === model)).length;
    return `Active · ${reported} of ${run.models.length} reported`;
}

function agentActivityRowHtml(run: AgentReviewRun, model: string): string {
    const activity = modelActivity(run, model);
    const child = model === FUSION_MODEL || run.transport === "sessions";
    const kind = run.transport === "sessions" ? "sub-session" : "child session";
    return `<li class="agent-activity-row" data-phase="${activity.phase}" data-run="${esc(run.runId)}" data-model="${esc(model)}">`
        + `<span class="agent-activity-icon">${child ? CHILD_SESSION_ICON : MODEL_ICON}</span>`
        + `<span class="agent-activity-label" title="${esc(`${model}${child ? ` (${kind})` : ""}`)}">`
        + `<span class="mono">${esc(model)}</span>${child ? `<span class="muted"> (${kind})</span>` : ""}</span>`
        + `<span class="agent-activity-status" title="${esc(activity.detail)}">${esc(activity.status)}</span>`
        + rowTimeHtml(reviewerTime(run, model))
        + reviewerUsageHtml(run, model)
        + `</li>`;
}

function agentActivityPanelHtml(runs: AgentReviewRun[]): string {
    const section = (run: AgentReviewRun, index: number) => {
        const context = [run.focus, run.revisionId].filter(Boolean).join(" · ");
        const start = timeOf(run.createdAt);
        const age = start === null ? ""
            : ` · <span data-elapsed-since="${esc(run.createdAt)}" title="Time since the run started"></span>`;
        return `<section class="agent-activity-section" aria-labelledby="agent-activity-run-${index}"><div class="agent-activity-section-header">`
            + `<h3 id="agent-activity-run-${index}">${esc(context || "Agentic review")}</h3><span class="muted">${esc(agentRunSummary(run))}${age}</span></div>`
            + `<ul class="agent-activity-list">${agentRunRowsHtml(run, (model) => agentActivityRowHtml(run, model))}</ul></section>`;
    };
    return `<div id="agent-activity-panel" class="agent-activity-panel" role="dialog" aria-labelledby="agent-activity-title" tabindex="-1" hidden>`
        + `<div class="agent-activity-header"><h2 id="agent-activity-title">Agentic review activity</h2>`
        + `<button type="button" class="agent-activity-close" data-action="agent-activity-close" aria-label="Close agentic review activity" title="Close">${CLOSE_ICON}</button></div>`
        + `<div class="agent-activity-body">${[...runs].reverse().map(section).join("")}</div>`
        + `<div class="agent-activity-footer"><button type="button" class="link" data-action="agent-activity-details">Open Agent reviews</button></div></div>`;
}

let agentActivityMarkup = "";

const activityLauncher = (): HTMLElement | null => $("#top .agent-review-launch");

// The panel lives in its own layer outside the header, so header re-renders leave its focus, scroll, and pointer alone.
// It is rebuilt only when its rows change; elapsed times tick in place.
function renderAgentActivity(): void {
    const layer = $("#agent-activity-layer");
    if (!layer) return;
    const runs = agentActivityRuns();
    if (!runs.length) state.agentActivityOpen = false;
    const markup = runs.length ? agentActivityPanelHtml(runs) : "";
    let action: string | null = null;
    let scroll = 0;
    if (markup !== agentActivityMarkup) {
        const focused = document.activeElement;
        action = focused instanceof HTMLElement && layer.contains(focused) ? focused.dataset.action ?? "" : null;
        scroll = $("#agent-activity-panel .agent-activity-body")?.scrollTop ?? 0;
        layer.innerHTML = markup;
        agentActivityMarkup = markup;
    }
    const panel = $("#agent-activity-panel");
    if (panel) panel.hidden = !state.agentActivityOpen;
    if (state.agentActivityOpen) {
        updateElapsedLabels();
        positionAgentActivity();
        if (action !== null) {
            const control = /^[\w-]+$/.test(action) ? $(`#agent-activity-panel [data-action="${action}"]`) : null;
            (control ?? panel)?.focus({ preventScroll: true });
        }
        const body = scroll ? $("#agent-activity-panel .agent-activity-body") : null;
        if (body) body.scrollTop = scroll;
    } else if (action !== null && !runs.length) {
        activityLauncher()?.focus();
    }
    syncAgentActivityTimer();
}

// Keeps the panel inside the viewport under its toggle, whichever end of the header row the toggle wraps to.
function positionAgentActivity(): void {
    const panel = $("#agent-activity-panel");
    const toggle = activityLauncher();
    if (!state.agentActivityOpen || !panel || !toggle || typeof toggle.getBoundingClientRect !== "function" || !window.innerWidth) return;
    const anchor = toggle.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(440, window.innerWidth - margin * 2);
    const bottom = window.innerHeight - margin;
    const minHeight = Math.min(160, Math.max(0, bottom - margin));
    const top = Math.max(margin, Math.min(Math.round(anchor.bottom + 4), bottom - minHeight));
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.round(Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin)))}px`;
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${Math.max(0, bottom - top)}px`;
}

let agentActivityTimer: number | undefined;

// Ticks the run age in place once a second while the panel shows an active run.
function syncAgentActivityTimer(): void {
    const live = state.agentActivityOpen && agentActivityRuns().length > 0;
    if (live && agentActivityTimer === undefined) {
        agentActivityTimer = window.setTimeout(() => {
            agentActivityTimer = undefined;
            updateElapsedLabels();
            syncAgentActivityTimer();
        }, 1000);
    } else if (!live && agentActivityTimer !== undefined) {
        clearTimeout(agentActivityTimer);
        agentActivityTimer = undefined;
    }
}

function openAgentActivity(): void {
    if (state.dialog || !agentActivityRuns().length) return;
    state.agentActivityOpen = true;
    document.querySelectorAll<HTMLElement>('[data-action="agent-activity-toggle"]').forEach((toggle) => { toggle.ariaExpanded = "true"; });
    renderAgentActivity();
    $("#agent-activity-panel")?.focus();
}

// Closing updates the existing elements instead of rebuilding the header, so the click that closed it still reaches its target.
function closeAgentActivity(returnFocus: boolean): void {
    if (!state.agentActivityOpen) return;
    state.agentActivityOpen = false;
    const panel = $("#agent-activity-panel");
    if (panel) panel.hidden = true;
    document.querySelectorAll<HTMLElement>('[data-action="agent-activity-toggle"]').forEach((toggle) => { toggle.ariaExpanded = "false"; });
    syncAgentActivityTimer();
    if (returnFocus) activityLauncher()?.focus();
}

function agentReviewDecisionsHtml(decisions: AgentRunDetail["decisions"]): string {
    if (!decisions) return "";
    if (decisions.kind === "completed") {
        return `<p class="review-summary agent-review-decisions" title="${esc(decisions.title)}">${esc(decisions.message)}</p>`;
    }
    return `<p class="${decisions.kind === "failed" ? "err" : "review-summary"}">${esc(decisions.message)}</p>`;
}

const VOTE_LABELS: Record<ConsensusVote["decision"], string> = { agree: "confirmed", disagree: "rejected", uncertain: "unsure" };

// What the reviewers were asked to do: focus, the goal or guidance they were given, and the review skills supplied.
function agentReviewSetupHtml(run: AgentReviewRun): string {
    const focus = run.focus === "both" ? "Bugs + simplifications" : run.focus === "simplify" ? "Simplifications" : "Bugs";
    const skills = (run.skills ?? []).map((skill) => `<span title="${esc(skill.release ? `Bundled release ${skill.release}` : "Bundled with Self-Review")}">${esc(skill.name)}</span>`).join(", ");
    return `<details class="agent-review-setup" data-history-key="${esc(`agent-setup:${run.runId}`)}"><summary>Review setup · ${esc(focus)}</summary>`
        + (run.intent ? `<p class="review-summary">Goal and guidance given to reviewers: ${esc(run.intent)}</p>` : "")
        + (skills ? `<p class="review-summary">Review skills: ${skills}</p>` : "")
        + (!run.intent && !skills ? `<p class="muted">No goal, guidance, or review skills were supplied.</p>` : "")
        + (run.transport === "sessions" ? `<ul class="agent-activity-list">${sessionRoleRowHtml(run, "root")}</ul>` : "")
        + `</details>`;
}

// A delivery change alters every composer's buttons, so it needs a full render once a diff is shown.
async function updateSettings(patch: import("../../types/contracts.js").SettingsPatch): Promise<void> {
    const before = deliveryMode();
    const previousMappings = JSON.stringify(state.settings?.instructionMappings ?? []);
    state.settings = await settingsApi.update(patch);
    const mappingsChanged = previousMappings !== JSON.stringify(state.settings.instructionMappings);
    if ((deliveryMode() !== before && state.snapshot) || mappingsChanged) {
        render();
    } else {
        renderTop();
        renderBanner();
        renderLoadStatus();
    }
}

async function saveConfigure(): Promise<void> {
    const d = state.dialog;
    if (!d || d.type !== "configure" || d.saving) return;
    d.saving = true;
    d.error = "";
    renderDialog();
    try {
        const mappingsChanged = JSON.stringify(d.instructionMappings) !== JSON.stringify(d.originalInstructionMappings);
        await updateSettings({
            autoSaveLearnedRules: d.autoSaveLearnedRules, delivery: d.delivery,
            // Leaving the effective limit unchanged keeps an unsaved repository on the default.
            ...(!state.settings || d.commentConcurrency !== commentConcurrencyLimit(state.settings) ? { commentConcurrency: d.commentConcurrency } : {}),
            ...(mappingsChanged ? {
                instructionMappings: d.instructionMappings,
                expectedInstructionMappings: d.originalInstructionMappings,
            } : {}),
        });
        d.saving = false;
        closeConfigure();
        toast(`Saved. ${autoSaveLabel()} · Delivery: ${DELIVERY[deliveryRepoMode()].pill}`);
    } catch (err: unknown) {
        d.saving = false;
        d.error = errorMessage(err);
        renderDialog();
        focusIn('#dialog [data-action="dialog-save"]');
    }
}

// Keeps Tab inside the open dialog; each radio group is a single tab stop (its checked radio).
function trapTab(e: KeyboardEvent): void {
    const groupStop = (name: string): HTMLInputElement | undefined => {
        const radios = Array.from(document.querySelectorAll<HTMLInputElement>(`#dialog input[name="${name}"]`));
        return radios.find((x) => x.checked) ?? radios[0];
    };
    const trapAllFocusable = state.dialog?.type === "agent-review" || state.dialog?.type === "configure";
    const deliveryStop = trapAllFocusable ? undefined : groupStop("delivery");
    const stops: HTMLElement[] = trapAllFocusable
        ? Array.from(document.querySelectorAll<HTMLElement>("#dialog input:not([disabled]), #dialog select:not([disabled]), #dialog textarea:not([disabled]), #dialog a[href], #dialog button:not([disabled])"))
        : [...(deliveryStop ? [deliveryStop] : []), ...Array.from(document.querySelectorAll<HTMLButtonElement>("#dialog button:not([disabled])"))];
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
    }
}

async function switchScope(scope: ReviewScope): Promise<void> {
    if (state.switching || scope === scopeOf(state.review)) return;
    state.switching = true;
    renderTop();
    renderSide();
    try {
        await api("POST", "scope", { scope });
        await loadState();
    } finally {
        state.switching = false;
        renderTop();
        renderSide();
    }
}

const workBadge = (count: number, title: string) => count ? `<span class="count" title="${esc(title)}">${count} to address</span>` : "";

function discussionCountsHtml(counts: DiscussionCounts | undefined): string {
    if (!counts?.total) return "";
    const count = discussionCountView(counts);
    return `<span class="thread-counts"><span class="discussion-total" title="${esc(count.title)}">${esc(count.label)}</span></span>`;
}

function navLabelHtml(name: string, counts: DiscussionCounts | undefined): string {
    const visible = navigationCounts(counts, state.snapshot?.files.length);
    return `<span class="nav-label"><span class="name">${esc(name)}</span>${discussionCountsHtml(visible)}</span>`;
}

const CHEVRON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const FOLDER_ICON = `<svg class="ficon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.75 3h4.1l1.5 1.5h6.9c.41 0 .75.34.75.75v7c0 .41-.34.75-.75.75H1.75A.75.75 0 0 1 1 12.25v-8.5c0-.41.34-.75.75-.75Z" fill="currentColor"/></svg>`;
const REVEAL_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 12.5v-9h4l1.5 1.5h5.5v2M1.5 12.5l2-5.5h11l-2 5.5Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`;

function revealLabel(): string {
    const platform = globalThis.navigator?.platform ?? "";
    if (/^win/i.test(platform)) return "Reveal in File Explorer";
    if (/^mac/i.test(platform)) return "Reveal in Finder";
    return "Open containing folder";
}

// The tree rows are not tab stops, so the tree copy is pointer-only; the file header copy stays keyboard reachable.
function revealButtonHtml(path: string, place: "tree" | "head"): string {
    const label = revealLabel();
    return `<button type="button" class="reveal-file ${place}" data-action="reveal-file" data-path="${esc(path)}" title="${label}" aria-label="${esc(`${label}: ${path}`)}"${place === "tree" ? ' tabindex="-1"' : ""}>${REVEAL_ICON}</button>`;
}

function lineStatHtml(adds: number, dels: number): string {
    return adds || dels ? `<span class="add">+${adds}</span> <span class="del">−${dels}</span>` : "0 text lines changed";
}

function fileStatHtml(file: DiffFile): string {
    const { label, hasLines } = fileStatView(file);
    const parts = [esc(label), hasLines ? lineStatHtml(file.additions, file.deletions) : ""];
    return `<span class="stat">${parts.filter(Boolean).join(" ")}</span>`;
}

function treeFiles(node: FileTreeNode): DiffFile[] {
    return node.files.concat(node.children.flatMap(treeFiles));
}

function treeHtml(node: FileTreeNode, depth: number, out: string[], counts: ReadonlyMap<string, DiscussionCounts>): void {
    const review = state.review;
    if (!review) return;
    const v = state.view;
    const collapsed = collapsedDirs().has(node.path);
    const files = treeFiles(node);
    const total = sumDiscussionCounts(files.map(f => counts.get(f.path)));
    const title = node.path === "" ? `${review.repoRoot} — ${scopeLabel(scopeOf(review))}` : node.path;
    out.push(`<div class="nav-item tree dir${v.type === "folder" && v.path === node.path ? " active" : ""}" data-action="nav" data-view="folder" data-path="${esc(node.path)}" style="--depth:${depth}" title="${esc(title)}" role="treeitem" aria-expanded="${!collapsed}">`
        + `<span class="twisty${collapsed ? "" : " open"}" data-action="fold" data-path="${esc(node.path)}" title="${collapsed ? "Expand" : "Collapse"}">${CHEVRON}</span>`
        + FOLDER_ICON
        + navLabelHtml(node.name, total)
        + `</div>`);
    if (collapsed) return;
    for (const child of node.children) treeHtml(child, depth + 1, out, counts);
    for (const f of node.files) {
        const letter = STATUS_LETTER[f.status] ?? "M";
        out.push(`<div class="nav-item tree${v.type === "file" && v.path === f.path ? " active" : ""}" data-action="nav" data-view="file" data-path="${esc(f.path)}" style="--depth:${depth + 1}" title="${esc(f.path)}${f.untracked ? " (untracked)" : ""}" role="treeitem">`
            + `<span class="twisty spacer-twisty"></span>`
            + `<span class="status-letter ${letter}">${letter}</span>`
            + navLabelHtml(f.path.slice(f.path.lastIndexOf("/") + 1), counts.get(f.path))
            + revealButtonHtml(f.path, "tree")
            + `${fileStatHtml(f)}</div>`);
    }
}

function setAllDirsCollapsed(collapse: boolean): void {
    const review = state.review;
    if (!review) return;
    const dirs: string[] = [];
    const walk = (node: FileTreeNode): void => {
        for (const child of node.children) {
            dirs.push(child.path);
            walk(child);
        }
    };
    if (collapse) walk(buildTree(state.snapshot?.files ?? []));
    state.collapsedDirs = new Set(dirs);
    localStorage.setItem(`sr:${review.reviewId}:collapsed`, JSON.stringify(dirs));
}

function descriptionHtml(view: ReturnType<typeof overviewViewModel>): string {
    const d = view.description;
    if (!d) return "";
    const content = `<div class="muted">${esc(d.metadata)}</div>`
        + (d.body !== undefined ? md(d.body) : `<div class="empty">No saved description. Descriptions are not generated automatically. Ask Copilot below to describe the purpose, behavior, scope, verification, and risks.</div>`);
    return `<div class="section-head"><h2>${esc(d.heading)}</h2><span class="spacer"></span>`
        + (view.empty ? "" : `<button data-action="discuss-description">Discuss / request edits</button>`)
        + `</div><div class="card description">${content}</div>`;
}

let renderedSide = "";
let fileFilters = { ...emptyFilters };
let fileChoice = "";
let fileMenu: "comparison" | "filter" | null = null;
let fileHistory: FileHistory | null = null;
let historyRequest: string | null = null;
let historyError = "";

function historyKey(r: Review | FileHistory) {
    // Restoring a hidden rename source can change attribution without changing the scoped diff or HEAD.
    return JSON.stringify("currentRevisionId" in r
        ? [r.reviewId, r.currentRevisionId, r.git?.headCommit, r.git?.headPaths, lastCompletedReview(r)?.revisionId ?? null]
        : [r.reviewId, r.revisionId, r.headCommit, r.headPaths, r.since]);
}

async function loadFileHistory(key: string) {
    historyRequest = key;
    historyError = "";
    try {
        const data = await api("GET", "file-history");
        if (historyRequest !== key) return;
        if (!isFileHistory(data)) throw new Error("Invalid file history response.");
        if (historyKey(data) !== key) {
            scheduleReload();
            throw new Error("Review changed. Reopen the menu to retry.");
        }
        fileHistory = data;
        if (fileChoice && !(fileChoice === "since" ? data.since : data.commits.some(c => c.oid === fileChoice))) {
            fileChoice = "";
            toast("The selected history entry is no longer in this review.");
        }
    } catch (err) {
        if (historyRequest !== key) return;
        historyError = errorMessage(err);
    }
    renderSide();
}

function fileControlsHtml(scope: ReviewScope, tree: ReturnType<typeof fileTreeView>) {
    const trigger = (name: string) => `data-action="file-menu" data-menu="${name}" aria-controls="file-menu" aria-expanded="${fileMenu === name}"${state.switching ? " disabled" : ""}`;
    const label = tree.label || (scope === "pending" ? "Uncommitted changes" : "All changes");
    return `<div class="tree-scope"><button ${trigger("comparison")} title="${esc(label)}"><span>${esc(label)}</span>${CHEVRON}</button>`
        + `<button ${trigger("filter")} class="${tree.count ? "filtered" : ""}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 3h14M4 8h8M6 13h4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>Filter${tree.count ? ` · ${tree.count}` : ""}</button></div>`;
}

function comparisonHtml(r: Review) {
    const view = comparisonView(r, state.snapshot?.files.length, fileChoice, fileHistory, ago);
    const option = ({ key, label, detail, count, range, selected }: typeof view.choices[number]) => {
        const live = key === "all" || key === "pending";
        const commit = !live && key !== "since";
        const action = live ? `data-action="scope" data-scope="${key}"` : `data-action="file-choice" data-choice="${esc(key)}"`;
        const title = live ? detail : `${detail} · Filter the tree only; diffs and agent review stay current.`;
        return `<button ${action} aria-pressed="${selected}" class="file-option${commit ? " commit" : ""}" title="${esc(title)}"${state.switching ? " disabled" : ""}>`
            + `<span class="check">${selected ? "✓" : ""}</span>`
            + (commit ? `<span class="muted mono">${esc(label)}</span><span>${esc(detail)}</span>`
                : `<span><strong>${esc(label)}</strong> <small class="mono muted">${esc(range)}</small><small class="muted detail">${esc(detail)}</small></span>`)
            + `<small class="muted">${count}</small></button>`;
    };
    return view.choices.map(option).join("")
        + (historyError ? `<div class="side-empty del">${esc(historyError)}</div>` : !fileHistory ? `<div class="side-empty">Loading file history…</div>` : "")
        + (view.commits.length ? `<div class="history-title muted">Branch commits · newest first</div>` + view.commits.map(option).join("") : "");
}

function filterHtml() {
    const select = (key: "discussion" | "status", label: string, options: string[][]) =>
        `<label>${label}<select data-filter="${key}">${options.map(([value, name]) =>
            `<option value="${esc(value)}"${fileFilters[key] === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;
    return `<div><strong>Filter files</strong><button class="link" data-action="file-close">Close</button></div>`
        + `<input type="search" aria-label="Filter files by path" placeholder="File name, path or glob (e.g. *.ts)" title="Try CCT, src/**/*.ts or *.ts, !*.test.ts" value="${esc(fileFilters.query)}" data-filter="query">`
        + select("discussion", "Discussions", [["", "All files"], ["open", "To address"], ["any", "With discussions"], ["none", "No discussions"]])
        + select("status", "Change type", [["", "Any change"], ["added", "Added"], ["modified", "Modified"], ["deleted", "Deleted"], ["renamed", "Renamed"]])
        + `<label>Folder<select data-filter="folder"></select></label>`
        + `<div><button class="link" data-action="file-clear">Clear filters</button><button class="primary" data-action="file-close"></button></div>`;
}

function closeFileMenu(restoreFocus: boolean) {
    if (!fileMenu) return;
    const trigger = $(`#side [data-menu="${fileMenu}"]`);
    fileMenu = null;
    requiredElement("#file-menu").hidden = true;
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger?.focus({ preventScroll: true });
}

function positionFileMenu() {
    if (!fileMenu) return;
    const menu = requiredElement("#file-menu");
    const rect = requiredElement(`#side [data-menu="${fileMenu}"]`).getBoundingClientRect();
    const side = requiredElement("#side").getBoundingClientRect();
    if (rect.bottom <= side.top || rect.top >= side.bottom) return closeFileMenu(false);
    menu.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(4, Math.min(rect.bottom + 4, innerHeight - menu.offsetHeight - 8))}px`;
}

function renderFileMenu(r: Review, tree: ReturnType<typeof fileTreeView>) {
    if (!fileMenu) return;
    const menu = requiredElement("#file-menu");
    const opening = menu.hidden || menu.className !== fileMenu;
    menu.hidden = false;
    menu.className = fileMenu;
    if (fileMenu === "comparison") {
        const focus = captureActionFocus(menu);
        const html = comparisonHtml(r);
        if (menu.innerHTML !== html) {
            menu.innerHTML = html;
            restoreActionFocus(menu, focus);
        }
    } else {
        // Keep the live input (including its caret and IME composition) while updating the tree.
        if (opening) menu.innerHTML = filterHtml();
        const folder = requiredElement('#file-menu [data-filter="folder"]');
        if (folder instanceof HTMLSelectElement && (folder.length !== tree.folders.length + 1
            || tree.folders.some((path, i) => folder.options[i + 1].value !== path))) {
            folder.replaceChildren(new Option("All folders", ""), ...tree.folders.map(path => new Option(path, path)));
            folder.value = fileFilters.folder;
        }
        const n = tree.visible.length;
        requiredElement("#file-menu .primary").textContent = `Show ${n} ${n === 1 ? "file" : "files"}`;
    }
    positionFileMenu();
    if (opening) (menu.querySelector<HTMLElement>('input, [aria-pressed="true"]') ?? menu.querySelector("button"))?.focus();
}

function renderSide(background = false): void {
    const r = state.review;
    if (!r) return;
    const all = state.snapshot?.files ?? [];
    const v = state.view;
    const completion = latestCompletion();
    const agentReviews = agentReviewsView(r, hasDraftReply);
    const counts = sidebarCounts(r.threads, agentReviews.outstanding, agentReviews.reportThreadIds, isPlaced);
    if (fileMenu === "comparison" || fileChoice) {
        const key = historyKey(r);
        if (historyRequest !== key) {
            fileHistory = null;
            if (r.git && r.currentRevisionId) void loadFileHistory(key);
            else historyError = "No current revision for file history.";
        }
    }
    const tree = fileTreeView(all, counts.files, fileFilters, fileChoice, fileHistory);
    const files = tree.visible;
    const html = [
        `<div class="nav-item${v.type === "overview" ? " active" : ""}" title="Review-wide and unplaced discussions; unplaced discussions may also count under their files." data-action="nav" data-view="overview">${navLabelHtml("Overview", counts.overview)}</div>`,
        ...(state.agentReviewAvailable || agentReviews.total || agentReviews.runs.length ? [`<div class="nav-item${v.type === "agent-comments" ? " active" : ""}" data-action="nav" data-view="agent-comments">${navLabelHtml("Agent reviews", { total: agentReviews.total, toAddress: agentReviews.outstanding.size })}</div>`] : []),
        `<div class="nav-item${v.type === "lessons" ? " active" : ""}" data-action="nav" data-view="lessons"><span class="name">Lessons learned</span>${workBadge(r.lessons.filter(l => lessonStatus(l) === "proposed").length, "Proposed lessons awaiting a decision")}</div>`,
        ...(completion ? [`<div class="nav-item history-nav${v.type === "history" ? " active" : ""}" data-action="nav" data-view="history" title="Review history: the diff and comments pull request #${completion.pullRequest.number} delivered"><span class="name">Delivered in PR #${completion.pullRequest.number}</span></div>`] : []),
        `<div class="section">${tree.heading}</div>`,
        fileControlsHtml(scopeOf(r), tree),
    ];
    if (files.length) {
        html.push(
            `<div class="tree-controls"><button class="link" data-action="fold-tree" data-fold="1">Collapse all</button><button class="link" data-action="fold-tree" data-fold="0">Expand all</button></div>`,
            `<div role="tree">`,
        );
        treeHtml(buildTree(files), 0, html, counts.files);
        html.push(`</div>`);
    } else if (fileChoice && !fileHistory) {
        html.push(`<div class="side-empty">${historyError ? esc(historyError) : "Loading file history…"}</div>`);
    } else if (tree.count) {
        html.push(`<div class="side-empty">No matching files. <button class="link" data-action="file-clear">Clear filters</button></div>`);
    } else if (fileChoice) {
        html.push(`<div class="side-empty">No matching files. <button class="link" data-action="scope" data-scope="${scopeOf(r)}">Clear history selection</button></div>`);
    } else if (state.snapshot) {
        const after = scopeOf(r) === "all" && r.git?.delivered?.separation === "separated" ? r.git.delivered.pullRequestNumber : null;
        html.push(`<div class="side-empty">${scopeOf(r) === "pending" ? "No uncommitted changes." : after ? `No changes after PR #${after}.` : "No changes against the base."}</div>`);
    }
    const markup = html.join("");
    if (background && markup === renderedSide) return renderFileMenu(r, tree);
    const side = requiredElement("#side");
    const focus = captureActionFocus(side);
    side.innerHTML = markup;
    renderedSide = markup;
    restoreActionFocus(side, focus);
    renderFileMenu(r, tree);
}

function focusedPinnedComposer(view: Extract<View, { path: string }>): boolean {
    const active = document.activeElement;
    const key = active instanceof HTMLTextAreaElement ? active.dataset.composer : undefined;
    return !!key && [...pinnedComposers].some(([pinnedKey, options]) => options.path !== undefined
        && (view.type === "folder" ? inDir(options.path, view.path) : options.path === view.path)
        && (pinnedKey === key || pinnedKey.endsWith(`:${key}`)));
}

// A missing file or folder stays selected only while its pinned composer has focus.
function mainHtml(): string {
    inlinePinnedComposers.clear();
    if (state.view.type === "file") {
        const file = displayFile(state.view.path);
        if (file) return fileView(file, {}, threadViewContext("file"));
    } else if (state.view.type === "folder") {
        if (filesUnder(state.view.path).length) return folderView(state.view.path, threadViewContext("folder"));
    }
    if ((state.view.type === "file" || state.view.type === "folder") && !focusedPinnedComposer(state.view)) {
        state.view = { type: "overview", linkedThreadId: state.view.linkedThreadId };
    }
    if (state.view.type === "history" && !latestCompletion()) state.view = { type: "overview" };
    return state.view.type === "lessons" ? lessonsView() : state.view.type === "agent-comments" ? agentCommentsView()
        : state.view.type === "history" ? historyView() : overviewView();
}

// Notes rendered above the view: unposted replies it does not show and comments whose diff location is gone.
function mainPrefixHtml(): string {
    return outsideDraftRepliesHtml() + [...pinnedComposers]
        .filter(([key]) => !inlinePinnedComposers.has(key))
        .map(([key, options]) => pinnedComposerHtml(key, options)).join("");
}

function pinnedComposerHtml(key: string, options: ComposerOptions, inline = false): string {
    const note = `<div class="muted">Diff changed. This comment keeps its original location in ${esc(options.revisionId)}.</div>`;
    // Beside its line the note follows the editor, so showing it does not move the editor.
    return `<div class="thread">${inline ? composerHtml(key, options) + note : note + composerHtml(key, options)}</div>`;
}

let renderedMain: string | null = null;
let renderedPrefix = "";

// Replaces the main pane and reports whether it did; a background render leaves unchanged markup in place,
// so an update that changes nothing on screen keeps the reader's DOM, focus and selection untouched.
function renderMain(background = false): boolean {
    const main = $("#main");
    if (!main) return false;
    captureDestinationFormDrafts(main);
    const html = mainHtml();
    if (background && html === renderedMain && mainPrefixHtml() === renderedPrefix) return false;
    renderedMain = html;
    renderedPrefix = "";
    // Keep each fold's open state and its focused summary across background renders. An open fold stays open; a closed
    // one stays closed unless the page's default for it newly turns open, e.g. for a new draft or active finding.
    const folds = new Map(Array.from(main.querySelectorAll<HTMLDetailsElement>("details[data-history-key]"),
        (d) => [d.dataset.historyKey, { open: d.open, defaultOpen: d.dataset.defaultOpen === "true" }] as const));
    const focused = document.activeElement?.closest<HTMLDetailsElement>("details[data-history-key]");
    const focusedKey = focused && main.contains(focused) ? focused.dataset.historyKey : undefined;
    const focusedVote = focusedKey?.startsWith("ar-votes:")
        ? document.activeElement?.closest<HTMLElement>('[data-action="agent-run-show"]')?.dataset.value : undefined;
    // An agent finding row keeps keyboard focus too; its key is the finding's stable value.
    const focusedRow = document.activeElement?.closest<HTMLElement>(".ar-issue[data-value]");
    const focusedRowValue = focusedRow && main.contains(focusedRow) ? focusedRow.dataset.value : undefined;
    main.innerHTML = html;
    for (const details of Array.from(main.querySelectorAll<HTMLDetailsElement>("details[data-history-key]"))) {
        const fold = folds.get(details.dataset.historyKey);
        if (fold) details.open = fold.open || (details.dataset.defaultOpen === "true" && !fold.defaultOpen);
        if (focusedKey && details.dataset.historyKey === focusedKey) {
            const button = focusedVote === undefined ? null
                : details.querySelector<HTMLElement>(`[data-action="agent-run-show"][data-value="${CSS.escape(focusedVote)}"]`);
            (button ?? details.querySelector("summary"))?.focus({ preventScroll: true });
        }
    }
    if (focusedRowValue !== undefined) {
        main.querySelector<HTMLElement>(`.ar-issue[data-value="${CSS.escape(focusedRowValue)}"]`)?.focus({ preventScroll: true });
    }
    return true;
}

type ComposerOptions = {
    label?: string;
    placeholder?: string;
    kind?: ThreadKind;
    path?: string;
    side?: DiffSide;
    startLine?: number;
    endLine?: number;
    alwaysOpen?: boolean;
    resumed?: boolean;
    revisionId?: string;
    // Where an unsent line or change comment was written in the diff, so it can stay there after the diff changes.
    line?: LinePlace;
    change?: ChangePlace;
};
const pinnedComposers = new Map<string, ComposerOptions>();
// Pinned comments the current main view shows in their place, so they are not repeated above the view.
const inlinePinnedComposers = new Set<string>();
const composerContexts = new Map<string, ComposerOptions>();
const pinnedComposersKey = (reviewId: string) => `sr:${reviewId}:pinned-composers`;

function persistPinnedComposers(): void {
    if (!state.review) return;
    const key = pinnedComposersKey(state.review.reviewId);
    if (pinnedComposers.size) localStorage.setItem(key, JSON.stringify([...pinnedComposers]));
    else localStorage.removeItem(key);
}

function restorePinnedComposers(reviewId: string): void {
    pinnedComposers.clear();
    try {
        const value: unknown = JSON.parse(localStorage.getItem(pinnedComposersKey(reviewId)) ?? "[]");
        if (!Array.isArray(value)) throw new Error("Pinned composers must be an array.");
        for (const entry of value) {
            if (!Array.isArray(entry) || typeof entry[0] !== "string" || !isRecord(entry[1])) continue;
            const [key, options] = entry as [string, Record<string, unknown>];
            if ((options.kind !== "file" && options.kind !== "line" && options.kind !== "change")
                || typeof options.path !== "string" || typeof options.revisionId !== "string"
                || (options.side !== undefined && options.side !== "old" && options.side !== "new")
                || (options.startLine !== undefined && typeof options.startLine !== "number")
                || (options.endLine !== undefined && typeof options.endLine !== "number")
                || (options.label !== undefined && typeof options.label !== "string")
                || (options.placeholder !== undefined && typeof options.placeholder !== "string")) continue;
            pinnedComposers.set(key, {
                kind: options.kind, path: options.path, revisionId: options.revisionId, alwaysOpen: true,
                side: options.side, startLine: options.startLine, endLine: options.endLine,
                label: options.label, placeholder: options.placeholder,
                line: isLinePlace(options.line) ? options.line : undefined,
                change: isChangePlace(options.change) ? options.change : undefined,
            });
        }
    } catch {
        localStorage.removeItem(pinnedComposersKey(reviewId));
    }
}

function pinComposers(): void {
    // Where a shown line or change comment sits in the diff it was written against.
    const place = (d: DOMStringMap): Pick<ComposerOptions, "line" | "change"> => {
        const file = d.path ? displayFile(d.path) : null;
        if (!file) return {};
        if (d.kind === "change") {
            const hunk = file.hunks.find((hunk) => {
                const range = hunk.gap ? null : hunkAnchorRange(hunk);
                return range && d.key === `change:${file.path}:${range.side}:${range.startLine}-${range.endLine}`;
            });
            return hunk ? { change: changePlace(hunk, diffBase()) } : {};
        }
        const sel = state.selection;
        const hunk = sel?.path === file.path ? file.hunks[sel.hunk] : undefined;
        if (d.kind !== "line") return {};
        const line = d.key && composerContexts.get(d.key)?.line;
        if (line) return { line };
        if (!sel || !hunk?.rows[sel.to]) return {};
        const range = selectionRange(file, sel);
        return d.key === lineComposerKey(file.path, range) ? { line: linePlace(file.hunks, sel.hunk, sel.to, diffBase()) } : {};
    };
    const pin = (key: string, options: ComposerOptions): string | null => {
        if (pinnedComposers.has(key)) return null;
        const draft = getDraft(key);
        const images = getDraftImages(key);
        const upload = imageUploads.get(key);
        const pending = state.pending.get(key);
        const active = document.activeElement;
        const focused = active instanceof HTMLTextAreaElement && active.dataset.composer === key;
        state.open.delete(key);
        composerContexts.delete(key);
        if (!draft && !images.length && !upload && !pending && !focused) return null;
        const pinnedKey = `pinned:${options.revisionId}:${key}`;
        pinnedComposers.set(pinnedKey, { ...options, alwaysOpen: true });
        setDraft(pinnedKey, draft);
        setDraft(key, "");
        setDraftImages(pinnedKey, images);
        setDraftImages(key, []);
        if (upload) {
            upload.key = pinnedKey;
            imageUploads.set(pinnedKey, upload);
            imageUploads.delete(key);
        }
        if (pending) {
            state.pending.set(pinnedKey, pending);
            state.pending.delete(key);
        }
        return pinnedKey;
    };
    for (const box of Array.from(document.querySelectorAll<HTMLElement>(".composer[data-kind]"))) {
        const d = box.dataset;
        if (!d.key || (d.kind !== "line" && d.kind !== "change" && d.kind !== "file") || pinnedComposers.has(d.key)) continue;
        const textarea = box.querySelector<HTMLTextAreaElement>("textarea");
        if (textarea) setDraft(d.key, textarea.value);
        const pinnedKey = pin(d.key, {
            kind: d.kind, path: d.path, side: d.side === "old" ? "old" : "new",
            startLine: d.start ? Number(d.start) : undefined, endLine: d.end ? Number(d.end) : undefined, revisionId: d.revision,
            label: composerContexts.get(d.key)?.label ?? box.querySelector(".label")?.textContent ?? "Comment on original selection", alwaysOpen: true,
            ...place(d),
        });
        if (pinnedKey) {
            d.key = pinnedKey;
            if (textarea) textarea.dataset.composer = pinnedKey;
        }
    }
    for (const [key, options] of composerContexts) pin(key, options);
    // Row indices belong to the previous snapshot, never to the refreshed diff.
    state.selection = null;
    persistPinnedComposers();
}

function hasComposerWork(key: string): boolean {
    const active = document.activeElement;
    return Boolean(getDraft(key) || getDraftImages(key).length || imageUploads.has(key) || state.pending.has(key)
        || (active instanceof HTMLTextAreaElement && active.dataset.composer === key));
}

function composerHtml(key: string, {
    label, placeholder, kind, path, side, startLine, endLine, alwaysOpen, revisionId, resumed, line,
}: ComposerOptions, composerView?: ThreadView["composer"]): string {
    const draft = composerView?.draft ?? getDraft(key);
    const images = composerView?.imageIds ?? getDraftImages(key);
    const uploading = composerView?.uploading ?? imageUploads.has(key);
    const showDraft = resumed || (kind === "line" && pinnedComposers.has(key) && (draft || images.length || uploading));
    // The HTML parser strips the first newline immediately after a textarea's opening tag.
    const draftHtml = (draft.startsWith("\n") ? "\n" : "") + esc(draft);
    const p = composerView
        ? composerView.pending ? { sending: composerView.sending, error: composerView.error } : undefined
        : state.pending.get(key);
    const open = composerView?.open ?? (alwaysOpen || state.open.has(key) || Boolean(draft) || Boolean(images.length) || Boolean(p) || uploading);
    const composerRevisionId = revisionId ?? composerView?.revisionId ?? state.review?.currentRevisionId ?? undefined;
    if (open && (kind === "line" || kind === "change" || kind === "file") && !pinnedComposers.has(key)) {
        composerContexts.set(key, { label, placeholder, kind, path, side, startLine, endLine, alwaysOpen: true, revisionId: composerRevisionId, line });
    }
    const data = [
        `data-key="${esc(key)}"`,
        key.startsWith("reply:") ? "" : `data-revision="${esc(composerRevisionId ?? "")}"`,
        kind ? `data-kind="${kind}"` : "",
        path ? `data-path="${esc(path)}"` : "",
        side ? `data-side="${side}"` : "",
        startLine ? `data-start="${startLine}"` : "",
        endLine ? `data-end="${endLine}"` : "",
    ].join(" ");
    const k = esc(key);
    const batching = composerView?.batching ?? (deliveryMode() !== "immediate");
    const disabled = p?.sending || uploading;
    const buttons = batching
        ? `<button data-action="submit" data-key="${k}" data-draft="0" title="Send this comment to Copilot right away"${disabled ? " disabled" : ""}>Send now</button>`
            + `<button class="primary" data-action="submit" data-key="${k}" data-draft="1" title="Hold this comment as a draft until you submit the review"${disabled ? " disabled" : ""}>${p?.sending ? "Saving…" : "Add to review"}</button>`
        : `<button class="primary" data-action="submit" data-key="${k}"${disabled ? " disabled" : ""}>${p?.sending ? "Sending…" : "Comment"}</button>`;
    return `<div class="composer${open ? " open" : ""}" ${data}>`
        + (label ? `<div class="label">${showDraft ? `<span class="delivery draft">Draft</span> ` : ""}${esc(label)}</div>` : "")
        + `<textarea data-composer="${k}" rows="1" placeholder="${esc(placeholder ?? "Write a comment…")}" ${p?.sending ? "disabled" : ""}>${draftHtml}</textarea>`
        + `<div class="review-commands" role="group" aria-label="Review commands" hidden></div>`
        + imagesHtml(images, key, Boolean(p?.sending))
        + (uploading ? `<div class="muted" role="status">Attaching image…</div>` : "")
        + (p?.error ? `<div class="err">${esc(p.error)}</div>` : "")
        + `<div class="bar"><span class="hint">/ for commands · Ctrl+Enter to ${batching ? "add to review" : "send"} · Esc to cancel${/^win/i.test(globalThis.navigator?.platform ?? "") ? " · Win+H for dictation" : ""}</span>`
        + `<button data-action="cancel" data-key="${k}">${showDraft ? "Discard" : "Cancel"}</button>`
        + `${buttons}</div>`
        + `</div>`;
}

function deliveryHtml(view: DeliveryNoticeView | null): string {
    if (!view) return "";
    const actions = view.actions.map((action) => {
        const data = action.action === "retry" ? `data-action="retry"` : `data-action="${action.action}"`;
        return `<button class="link" ${data} data-message="${esc(view.messageId)}">${esc(action.label)}</button>`;
    }).join(" · ");
    return `<span class="delivery ${view.className}"${view.title !== undefined ? ` title="${esc(view.title)}"` : ""}>${esc(view.text)}${actions ? ` · ${actions}` : ""}</span>`;
}

function mappingForPath(reviewedPath: string): InstructionMapping | undefined {
    const caseSensitive = state.settings?.pathCaseSensitive ?? true;
    const normalize = (value: string) => {
        const normalized = value.replace(/\\/g, "/").replace(/^\.\/+/, "");
        return caseSensitive ? normalized : normalized.toLowerCase();
    };
    const file = normalize(reviewedPath);
    return [...(state.settings?.instructionMappings ?? [])]
        .filter((mapping) => {
            const prefix = normalize(mapping.pathPrefix);
            return !prefix || file === prefix || file.startsWith(`${prefix}/`);
        })
        .sort((a, b) => b.pathPrefix.length - a.pathPrefix.length)[0];
}

function reviewedPathForLesson(lesson: Lesson): string | undefined {
    if (lesson.reviewedPath !== undefined) return lesson.reviewedPath;
    const thread = findAnyThread(lesson.threadId);
    if (thread?.kind === "overview") return "";
    return thread?.location?.path ?? thread?.anchor?.path;
}

function suggestedDestination(lesson: Lesson, reviewedPath = lesson.reviewedPath): NonNullable<Lesson["destination"]> {
    if (lesson.destination) return lesson.destination;
    const extension = reviewedPath?.replace(/\\/g, "/").split(".").at(-1)?.toLowerCase() ?? "";
    const names: Record<string, string> = {
        cs: "csharp", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
        ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", py: "python", ps1: "powershell", go: "go",
        rs: "rust", java: "java", rb: "ruby", php: "php", sh: "shell", sql: "sql",
    };
    const language = names[extension];
    return language
        ? { kind: "language", language, applyTo: `**/*.${extension}` }
        : { kind: "general" };
}

function lessonDestinationSignature(lesson: Lesson, reviewedPath: string | undefined): string {
    return JSON.stringify([lesson.rule, lesson.scope, reviewedPath ?? null]);
}

function destinationFormDraftKey(lessonId: string, messageId: string): string {
    return JSON.stringify([lessonId, messageId]);
}

function captureDestinationFormDrafts(main: HTMLElement): void {
    for (const form of Array.from(main.querySelectorAll<HTMLElement>("[data-lesson-form]"))) {
        const lessonId = form.dataset.lessonForm;
        const messageId = form.dataset.lessonMessage;
        const signature = form.dataset.lessonSignature;
        const input = (name: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
        const pathPrefix = input("pathPrefix");
        const instructionRoot = input("instructionRoot");
        const splitLanguageSpecific = input("splitLanguageSpecific");
        const destinationKind = input("destinationKind");
        const language = input("language");
        const applyTo = input("applyTo");
        const details = form.querySelector<HTMLDetailsElement>("details.lesson-destination");
        if (!lessonId || !messageId || !signature || !pathPrefix || !instructionRoot || !splitLanguageSpecific
            || !destinationKind || !language || !applyTo || !details) continue;
        destinationFormDrafts.set(destinationFormDraftKey(lessonId, messageId), {
            signature,
            edited: form.dataset.destinationEdited === "true",
            pathPrefix: pathPrefix.value,
            instructionRoot: instructionRoot.value,
            splitLanguageSpecific: splitLanguageSpecific instanceof HTMLInputElement && splitLanguageSpecific.checked,
            destinationKind: destinationKind.value === "language" ? "language" : "general",
            language: language.value,
            applyTo: applyTo.value,
            detailsOpen: details.open,
            expectedMappings: form.dataset.expectedMappings ?? currentMappingsSnapshot(),
        });
    }
}

function currentMappingsSnapshot(): string {
    return JSON.stringify(state.settings?.instructionMappings ?? []);
}

// A failed save may follow a concurrent mapping change, so reload the stored mappings for the card and its next save.
// An edited card keeps the mappings it was edited against; if they changed since, show the stored destination again.
async function refreshDestinationAfterFailedSave(form: HTMLElement): Promise<void> {
    const lessonId = form.dataset.lessonForm;
    const messageId = form.dataset.lessonMessage;
    if (!lessonId || !messageId) return;
    await loadState();
    if (form.dataset.destinationEdited !== "true") return;
    const key = destinationFormDraftKey(lessonId, messageId);
    const draft = destinationFormDrafts.get(key);
    if (draft && draft.expectedMappings === currentMappingsSnapshot()) return;
    destinationFormDrafts.delete(key);
    for (const current of Array.from(document.querySelectorAll<HTMLElement>("#main [data-lesson-form]"))) {
        if (current.dataset.lessonForm === lessonId && current.dataset.lessonMessage === messageId) delete current.dataset.destinationEdited;
    }
    render();
}

function destinationFormProposal(form: HTMLElement): { mapping: InstructionMapping; destination: NonNullable<Lesson["destination"]> } {
    const input = (name: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    const root = input("instructionRoot")?.value.replace(/\/+$/, "") ?? "";
    const kind = input("destinationKind")?.value === "language" ? "language" : "general";
    const splitInput = input("splitLanguageSpecific");
    const language = input("language")?.value.trim() ?? "";
    const applyTo = input("applyTo")?.value.trim() ?? "";
    return {
        mapping: {
            pathPrefix: input("pathPrefix")?.value ?? "",
            instructionRoot: root,
            splitLanguageSpecific: splitInput instanceof HTMLInputElement ? splitInput.checked : true,
        },
        destination: kind === "language" ? { kind, language, applyTo } : { kind: "general" },
    };
}

async function updateDestinationPreview(form: HTMLElement): Promise<{ savedTo: string; needsConfirmation: boolean } | null> {
    const lessonId = form.dataset.lessonForm;
    const preview = form.querySelector<HTMLElement>("[data-destination-preview]");
    if (!lessonId || !preview) return null;
    const proposal = destinationFormProposal(form);
    const key = JSON.stringify(proposal);
    const existing = destinationPreviewRequests.get(form);
    if (existing?.key === key) return existing.promise;
    const requestId = Symbol();
    form.dataset.destinationPreviewKey = key;
    form.dataset.destinationPreviewState = "loading";
    preview.textContent = "Resolving actual destination…";
    const isCurrentRequest = () => form.dataset.destinationPreviewKey === key
        && destinationPreviewRequests.get(form)?.requestId === requestId;
    const promise = (async () => {
        try {
            const result: unknown = await api("POST", `lessons/${encodeURIComponent(lessonId)}/destination`, proposal);
            if (!isRecord(result) || typeof result.savedTo !== "string" || typeof result.needsConfirmation !== "boolean") {
                throw new Error("The provider returned an invalid destination preview.");
            }
            if (isCurrentRequest()) {
                form.dataset.destinationPreviewState = "ready";
                form.dataset.resolvedDestination = result.savedTo;
                preview.textContent = `${result.savedTo}${result.needsConfirmation ? " (new file; confirmation required)" : ""}`;
            }
            return { savedTo: result.savedTo, needsConfirmation: result.needsConfirmation };
        } catch (error: unknown) {
            if (isCurrentRequest()) {
                form.dataset.destinationPreviewState = "error";
                preview.textContent = `Unable to resolve destination: ${errorMessage(error)}`;
            }
            if (destinationPreviewRequests.get(form)?.requestId === requestId) destinationPreviewRequests.delete(form);
            return null;
        }
    })();
    destinationPreviewRequests.set(form, { key, requestId, promise });
    return promise;
}

function refreshDestinationPreviews(): void {
    for (const form of Array.from(document.querySelectorAll<HTMLElement>("#main [data-lesson-form]"))) {
        if (form.dataset.destinationPreviewState !== "ready") void updateDestinationPreview(form);
    }
}

function lessonDestinationForm(lesson: Lesson, messageId: string): string {
    const reviewedPath = reviewedPathForLesson(lesson);
    const mapping = reviewedPath !== undefined ? mappingForPath(reviewedPath) : undefined;
    const parent = reviewedPath?.replace(/\\/g, "/").split("/").slice(0, -1).join("/") ?? "";
    const suggestion = suggestedDestination(lesson, reviewedPath);
    const inferred = lesson.inferredMapping;
    const signature = lessonDestinationSignature(lesson, reviewedPath);
    const draftKey = destinationFormDraftKey(lesson.lessonId, messageId);
    const previousDraft = destinationFormDrafts.get(draftKey);
    const draft = previousDraft?.signature === signature ? previousDraft : undefined;
    if (previousDraft && !draft) destinationFormDrafts.delete(draftKey);
    const editedDraft = draft?.edited ? draft : undefined;
    const destination = editedDraft
        ? { kind: editedDraft.destinationKind, language: editedDraft.language, applyTo: editedDraft.applyTo }
        : inferred && !mapping ? { ...suggestion, kind: "general" } : suggestion;
    const prefix = editedDraft?.pathPrefix ?? mapping?.pathPrefix ?? inferred?.pathPrefix ?? destination.pathPrefix ?? parent;
    const root = editedDraft?.instructionRoot ?? mapping?.instructionRoot ?? inferred?.instructionRoot ?? destination.instructionRoot ?? parent;
    const splitLanguageSpecific = editedDraft?.splitLanguageSpecific ?? mapping?.splitLanguageSpecific ?? !inferred;
    return `<details class="lesson-destination"${draft?.detailsOpen ? " open" : ""}><summary>${inferred ? "Suggest a different mapping if needed" : "Confirm repository destination"}</summary>`
        + (inferred ? `<p>Confirm this mapping for future rules, or change the destination to move this rule and remember the new mapping.</p>` : "")
        + `<p class="muted">Reviewed file: <code>${esc(reviewedPath ?? "path unavailable")}</code>. This per-user mapping is shared by clones and worktrees of the same repository.</p>`
        + `<label>Path prefix <input name="pathPrefix" value="${esc(prefix)}" placeholder="(repository root)"></label>`
        + `<label>Instruction root <input name="instructionRoot" value="${esc(root)}" placeholder="(repository root)"></label>`
        + `<label><input type="checkbox" name="splitLanguageSpecific"${splitLanguageSpecific ? " checked" : ""}> Split language-specific rules into scoped files</label>`
        + `<label>Rule type <select name="destinationKind"><option value="language"${destination.kind === "language" ? " selected" : ""}>Language-specific</option><option value="general"${destination.kind === "general" ? " selected" : ""}>Repository-wide</option></select></label>`
        + `<label>Language <input name="language" value="${esc(destination.language ?? "")}" placeholder="csharp"></label>`
        + `<label>applyTo <input name="applyTo" value="${esc(destination.applyTo ?? "")}" placeholder="**/*.cs"></label>`
        + `<p class="muted">Actual destination: <code data-destination-preview>Resolving actual destination…</code></p>`
        + `<button data-action="save-lesson" data-lesson="${esc(lesson.lessonId)}">${inferred ? "Apply mapping and move if needed" : "Confirm destination and save guideline"}</button>`
        + `</details>`;
}

function saveLessonButton(l: Lesson, messageId: string, canSave: boolean): string {
    if (!canSave) return "";
    if (l.scope === "repo") {
        const reviewedPath = reviewedPathForLesson(l);
        const signature = lessonDestinationSignature(l, reviewedPath);
        const draftKey = destinationFormDraftKey(l.lessonId, messageId);
        const draft = destinationFormDrafts.get(draftKey);
        const edited = draft?.signature === signature && draft.edited;
        const expectedMappings = edited ? draft.expectedMappings : currentMappingsSnapshot();
        const move = l.inferredMapping && l.savedTo ? ` data-move-from="${esc(l.savedTo)}"` : "";
        return ` <span data-lesson-form="${esc(l.lessonId)}" data-lesson-message="${esc(messageId)}" data-lesson-signature="${esc(signature)}"${edited ? ' data-destination-edited="true"' : ""} data-expected-mappings="${esc(expectedMappings)}" data-rule="${esc(l.rule)}" data-scope="${esc(l.scope)}"${move}>`
            + `${lessonDestinationForm(l, messageId)}${l.saveError ? ` <span role="status">${esc(l.saveError)}</span>` : ""}</span>`;
    }
    return ` <button data-action="save-lesson" data-lesson="${esc(l.lessonId)}" data-proposal="${esc(JSON.stringify({ rule: l.rule, scope: l.scope }))}">Save guideline</button>`
        + (l.saveError ? ` <span role="status">${esc(l.saveError)}</span>` : "");
}

function messageLessonBadge(view: MessageView["lessons"][number]): string {
    return `<span class="badge lesson-${view.status}" title="${esc(view.statusTitle)}">${view.status}</span>`;
}

function messageHtml(view: MessageView): string {
    const m = view.message;
    return `<div class="msg" data-message-id="${esc(m.messageId)}">`
        + `<div class="msg-head"><span class="avatar${view.avatarAgent ? " agent" : ""}">${view.avatar}</span>`
        + `<span class="who">${view.speaker}</span><span class="when" title="${esc(m.createdAt)}">${esc(ago(m.createdAt))}</span>`
        + (view.outcome ? `<span class="outcome ${esc(view.outcome)}">${esc(view.outcome)}</span>` : "")
        + deliveryHtml(view.delivery)
        + (view.savedLesson ? `<span class="badge lesson-saved">Lesson learned</span>` : "")
        + `</div>${md(m.body)}${imagesHtml(m.imageIds ?? [])}`
        + (view.verification ? `<div class="verification">Verification: ${inline(view.verification)}</div>` : "")
        + (view.lessons.length ? `<div class="lessons">Guidelines:<ul>${view.lessons.map((lesson) => {
            const l = lesson.lesson;
            return `<li><span class="badge">${esc(l.scope)}</span> ${messageLessonBadge(lesson)} ${l.savedTo ? "<strong>Generalization:</strong> " : ""}${inline(l.rule)}`
                + (l.savedTo ? ` <span class="muted">Saved to <code>${esc(l.savedTo)}</code></span>` : "")
                + `${saveLessonButton(l, m.messageId, lesson.canSave)}</li>`;
        }).join("")}</ul></div>` : "")
        + `</div>${findingEvidenceHtml(view.findingEvidence, m.messageId)}`;
}

function findingEvidenceHtml(view: ThreadView["findingEvidence"], messageId: string): string {
    if (!view) return "";
    return `<details class="finding-evidence" data-history-key="evidence:${esc(messageId)}"><summary>Evidence and verification</summary><dl>`
        + view.sections.map((section) => `<dt>${section.label}</dt><dd>${section.text === null ? "Not recorded" : md(section.text)}</dd>`).join("")
        + `</dl>`
        + view.contributions.map((item) => `<section><strong>${esc(item.model)}</strong>`
            + (item.severity || item.assessment ? `<p>${esc(item.assessment ?? "Not recorded")} / ${esc(item.severity ?? "Not recorded")}</p>` : "")
            + (item.anchor ? `<p>${esc(item.anchor)}</p>` : "")
            + `${md(item.body)}<dl>`
            + item.evidence.map((section) => `<dt>${section.label}</dt><dd>${section.text === null ? "Not recorded" : md(section.text)}</dd>`).join("")
            + `</dl></section>`).join("")
        + (view.votes.length ? `<h4>Reviewer discussion and votes</h4>${view.votes.map((vote) =>
            `<p><strong>${esc(vote.model)}: ${esc(vote.decision)}${vote.severity ? ` · ${esc(vote.severity)}` : ""}</strong><br>${esc(vote.discussion)}<br>${esc(vote.rationale)}</p>`).join("")}` : "")
        + `</details>`;
}

const replyKey = (threadId: string) => `reply:${threadId}`;
const hasDraftReply = (threadId: string) => Boolean(getDraft(replyKey(threadId)) || getDraftImages(replyKey(threadId)).length);
const threadDefaultsCollapsed = (t: ReviewThread) =>
    threadView(t, threadViewContext()).defaultCollapsed;
const threadCollapsed = (t: ReviewThread, context: ThreadViewContext = threadViewContext()) =>
    threadView(t, context).collapsed;

function outsideDraftRepliesHtml(): string {
    const drafts = state.review?.threads.filter((t) => hasDraftReply(t.threadId));
    if (!drafts?.length) return "";
    const visible = new Set(Array.from(document.querySelectorAll<HTMLElement>("#main [data-thread-id]"), (el) => el.dataset.threadId));
    const links = drafts.filter((t) => !visible.has(t.threadId)).map((t) =>
        `<div><button class="link" data-action="jump" data-thread="${esc(t.threadId)}">Resume reply</button> · ${esc(locLabel(t))}</div>`,
    );
    return links.length ? `<div class="card"><strong>Unposted replies outside this view</strong>${links.join("")}</div>` : "";
}

function threadHtml(t: ReviewThread, context: ThreadViewContext = threadViewContext()): string {
    const view = threadView(t, context);
    const head = `<div class="thread-head">`
        + `<span class="badge kind">${esc(view.kindLabel)}</span>`
        + view.findingBadges.map((badge) => `<span class="badge"${badge.title ? ` title="${esc(badge.title)}"` : ""}>${esc(badge.text)}</span>`).join("")
        + `<span class="loc">${view.showLocation ? `<button class="link" data-action="jump" data-thread="${esc(view.threadId)}">${esc(view.location)}</button>` : esc(view.location)}`
        + (view.movedLocation ? ` <span class="muted" title="${esc(view.movedLocation.title)}">${esc(view.movedLocation.text)}</span>` : "")
        + `</span>`
        + (view.anchorChange ? `<span class="badge outdated" title="${esc(view.anchorChange.note)}">${esc(view.anchorChange.label)}</span>` : "")
        + (view.applicability ? `<span class="badge outdated" title="${esc(view.applicability.title)}">${esc(view.applicability.label)}</span>` : "")
        + (view.statusBadge ? `<span class="badge ${view.statusBadge.className}">${esc(view.statusBadge.label)}</span>` : "")
        + threadStatusSelectHtml(view)
        + (view.collapsed ? view.pendingDeliveries.map(deliveryHtml).join("") : "")
        + (view.collapsed && view.hasDraftReply ? `<span class="badge">Unposted reply</span>` : "")
        + `<button class="link" data-action="toggle" data-thread="${esc(view.threadId)}" aria-expanded="${!view.collapsed}">${view.collapsed ? "Show" : "Hide"}</button>`
        + `</div>`;
    const original = view.originalCode
        ? `<div class="original muted">Originally commented code (${esc(view.originalCode.revisionId)}, ${esc(view.originalCode.lines)}):<pre>${esc(view.originalCode.selectedLines.join("\n"))}</pre></div>`
        : "";
    const reply = composerHtml(view.composer.key, {
        placeholder: view.composer.placeholder,
        revisionId: view.composer.revisionId ?? undefined,
    }, view.composer);
    const actions = findingActionsHtml(view);
    const statusActions = view.statusAction
        ? `<div class="thread-status-actions">${threadStatusButtonHtml(view.threadId, view.statusAction)}</div>` : "";
    const triage = view.triage
        ? `<p class="review-summary"><strong>Child discussion · ${esc(view.triage.label)}</strong>: ${esc(view.triage.reason)}</p>` : "";
    return `<div class="thread${view.collapsed ? " collapsed" : ""}" data-thread-id="${esc(view.threadId)}">${head}<div class="thread-body">${original}${view.messages.map(messageHtml).join("")}${triage}${actions}${reply}${statusActions}</div></div>`;
}

function threadStatusSelectHtml(view: ThreadView): string {
    const options = view.status.options.map((option) =>
        `<option value="${option.value}"${option.value === view.status.value ? " selected" : ""}>${option.label}</option>`,
    ).join("");
    return `<select data-action="status" data-thread="${esc(view.threadId)}" title="Thread status"${view.status.pending ? " disabled" : ""}>${options}</select>`;
}

// Approve, Discuss, the usefulness rating and Resolve/Reactivate for an agent finding, wherever it is shown.
function findingActionsHtml(view: ThreadView): string {
    const actions = view.findingActions;
    if (!actions) return "";
    const approval = actions.approval;
    const note = approval.note
        ? `<span class="finding-note" data-state="${esc(approval.state)}">${esc(approval.note)}</span>` : "";
    return `<div class="finding-actions"><button class="primary" data-action="approve-finding" data-thread="${esc(view.threadId)}"${approval.revalidate ? ` data-revalidate="true"` : ""} title="${esc(approval.title)}"${approval.enabled ? "" : " disabled"}>${esc(approval.label)}</button>`
        + `<button data-action="discuss-finding" data-thread="${esc(view.threadId)}"${actions.discuss.enabled ? "" : " disabled"}>${esc(actions.discuss.label)}</button>`
        + `<span class="finding-usefulness" aria-label="Rate this finding's usefulness">`
        + actions.usefulness.map((action) => `<button data-action="rate-finding" data-thread="${esc(view.threadId)}" data-usefulness="${action.value}" aria-pressed="${action.pressed}"${action.pending ? " disabled aria-busy=\"true\"" : ""}>${esc(action.label)}</button>`).join("")
        + `</span>${threadStatusButtonHtml(view.threadId, actions.status)}${note}</div>`;
}

async function setFindingUsefulness(threadId: string, usefulness: "useful" | "not-useful"): Promise<void> {
    if (state.usefulnessUpdates.has(threadId)) return;
    state.usefulnessUpdates.add(threadId);
    render();
    try {
        try {
            await api("POST", `threads/${encodeURIComponent(threadId)}/usefulness`, { usefulness });
        } catch (error: unknown) {
            toast(errorMessage(error), true);
        }
        await loadState().catch((error: unknown) => toast(errorMessage(error), true));
    } finally {
        state.usefulnessUpdates.delete(threadId);
        render();
    }
}

// One-click Resolve for an active thread or Reactivate for any other status; the Discussions header dropdown keeps the rest.
// An agent finding shows it beside Approve and Discuss; other threads show it below the reply composer.
function threadStatusButtonHtml(threadId: string, view: NonNullable<ThreadView["statusAction"]> | NonNullable<ThreadView["findingActions"]>["status"]): string {
    return `<button type="button" data-action="thread-status" data-thread="${esc(threadId)}" data-status="${view.target}" title="${esc(view.title)}"`
        + `${view.pending ? " disabled aria-busy=\"true\"" : ""}>${esc(view.label)}</button>`;
}

// Saves a thread status through the same endpoint as the header dropdown. A failure is reported and the
// reloaded state keeps the thread's previous status.
async function setThreadStatus(threadId: string, status: ThreadStatus): Promise<void> {
    if (state.statusUpdates.has(threadId)) return;
    state.statusUpdates.set(threadId, status);
    render();
    try {
        try {
            await api("POST", `threads/${encodeURIComponent(threadId)}/status`, { status });
            if (status !== "active") state.expanded.delete(threadId);
        } catch (err: unknown) {
            toast(errorMessage(err), true);
        }
        // Hold the guard until the reload, so a render before it cannot re-enable the stale controls.
        await loadState().catch((err: unknown) => toast(errorMessage(err), true));
    } finally {
        state.statusUpdates.delete(threadId);
        render();
    }
}

// Explains an empty diff and, for pending changes, offers the way back to the full branch diff.
function emptyDiffHtml(): string {
    const files = state.snapshot?.files;
    if (!files || files.length) return "";
    if (scopeOf(state.review) === "pending") {
        return `<div class="card empty-diff"><strong>No uncommitted changes.</strong> The working tree matches HEAD, so there is nothing to review in this scope.`
            + ` <button data-action="scope" data-scope="all">Switch to All changes</button></div>`;
    }
    const delivered = state.review?.git?.delivered;
    if (delivered?.separation === "separated") {
        return `<div class="card empty-diff"><strong>No changes after PR #${delivered.pullRequestNumber}.</strong> Everything on this branch was delivered by the merged pull request.`
            + ` <button data-action="nav" data-view="history">Open review history</button></div>`;
    }
    return `<div class="card empty-diff"><strong>No changes to review.</strong> Nothing differs from ${esc(state.review?.base)}.</div>`;
}

const DISPOSITIONS: Record<ThreadStatus, string> = { active: "Unresolved", resolved: "Resolved", wontfix: "Won't fix", closed: "Closed" };

function historyMessageHtml(m: ReviewMessage): string {
    const agent = m.author === "agent";
    return `<div class="msg" data-message-id="${esc(m.messageId)}">`
        + `<div class="msg-head"><span class="avatar${agent ? " agent" : ""}">${agent ? "AI" : "Me"}</span>`
        + `<span class="who">${agent ? "Copilot" : "You"}</span><span class="when" title="${esc(m.createdAt)}">${esc(ago(m.createdAt))}</span>`
        + (agent && m.outcome ? `<span class="outcome ${esc(m.outcome)}">${esc(m.outcome)}</span>` : "")
        + (m.delivery?.state === "draft" ? `<span class="badge" title="This draft was held and never sent to Copilot">Draft, never sent</span>` : "")
        + `</div>${md(m.body)}${imagesHtml(m.imageIds ?? [])}`
        + (m.verification ? `<div class="verification">Verification: ${inline(m.verification)}</div>` : "")
        + `</div>`;
}

// Read-only: history keeps each thread exactly as it was, so there is no status control or reply box.
function archivedThreadHtml(t: ReviewThread): string {
    const followUps = state.review?.threads.filter((f) => f.followUpOf === t.threadId).length ?? 0;
    return `<div class="thread archived" data-thread-id="${esc(t.threadId)}"><div class="thread-head">`
        + `<input type="checkbox" data-action="history-select" data-thread="${esc(t.threadId)}" aria-label="${esc(`Select ${locLabel(t)} for follow-up`)}"${state.historySelection.has(t.threadId) ? " checked" : ""}>`
        + `<span class="badge kind">${esc(t.kind)}</span>`
        + (t.agentReview ? `<span class="badge">${esc(categoryLabel(t.agentReview.category))}</span>` : "")
        + `<span class="loc">${esc(locLabel(t))}</span>`
        + `<span class="badge st-${esc(t.status)}" title="Status when the pull request merged. Moving to history does not change it.">${DISPOSITIONS[t.status]}</span>`
        + (followUps ? `<span class="badge" title="Carried into the current work with Start follow-up">Followed up</span>` : "")
        + `</div><div class="thread-body">${t.messages.map(historyMessageHtml).join("")}</div></div>`;
}

function historyDiff(revisionId: string): HistoryDiff {
    const known = state.historyDiffs.get(revisionId);
    if (known) return known;
    const loading: HistoryDiff = { status: "loading" };
    state.historyDiffs.set(revisionId, loading);
    const reviewId = state.review?.reviewId;
    void api("GET", `snapshot/${encodeURIComponent(revisionId)}`).then(
        (value) => ({ status: "ready", snapshot: parseSnapshot(value) }) as const,
        (error: unknown) => ({ status: "failed", error: errorMessage(error) }) as const,
    ).then((entry) => {
        if (state.review?.reviewId !== reviewId) return;
        state.historyDiffs.set(revisionId, entry);
        if (state.view.type === "history") render();
    });
    return loading;
}

function historyFileHtml(revisionId: string, file: DiffFile): string {
    const prefix = { add: "+", del: "-", ctx: " " } as const;
    const body = file.binary || !file.hunks.length
        ? `<div class="muted history-note">${esc(file.note ?? (file.binary ? "Binary file" : "No textual changes"))}</div>`
        : file.hunks.map((hunk) => (hunk.gap ? "" : `<div class="hunk-head"><span class="h">${esc(hunk.header ?? "")}</span></div>`)
            + `<table class="rows"><colgroup><col style="width:52px"><col style="width:52px"><col></colgroup><tbody>`
            + hunk.rows.map((row) => `<tr class="row ${row.t}"><td class="ln">${row.o ?? ""}</td><td class="ln">${row.n ?? ""}</td>`
                + `<td class="code" data-p="${prefix[row.t]}">${esc(row.s)}</td></tr>`).join("")
            + `</tbody></table>`).join("");
    const name = file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path;
    return `<details class="history-file" data-history-key="${esc(`${revisionId}\n${file.path}`)}"><summary><span class="badge">${STATUS_LETTER[file.status] ?? "M"}</span><span class="mono">${esc(name)}</span>`
        + `${fileStatHtml(file)}</summary><div class="diff">${body}</div></details>`;
}

function historySectionHtml(completion: ReviewCompletion): string {
    const pr = completion.pullRequest;
    const ids = new Set(completion.archivedThreadIds);
    const threads = state.archived.filter((t) => ids.has(t.threadId));
    const unresolved = threads.filter((t) => t.status === "active").length;
    const merged = pr.mergedAt ? new Date(pr.mergedAt).toLocaleString() : "";
    const diff = completion.deliveredRevisionId ? historyDiff(completion.deliveredRevisionId) : null;
    const diffHtml = !diff ? `<p class="muted">No diff was captured before this pull request merged.</p>`
        : diff.status === "loading" ? `<p class="muted">Loading the delivered diff...</p>`
        : diff.status === "failed" ? `<p class="del">Could not load the delivered diff: ${esc(diff.error)}</p>`
        : diff.snapshot.files.length ? diff.snapshot.files.map((file) => historyFileHtml(completion.deliveredRevisionId!, file)).join("")
        : `<p class="muted">The last revision before the merge had no changes.</p>`;
    return `<section class="history-section" aria-label="Delivered in pull request ${pr.number}">`
        + `<div class="card history-summary"><strong>Completed · <a href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer" data-external-link>PR #${pr.number}</a> merged${pr.baseRefName ? ` into ${esc(pr.baseRefName)}` : ""}</strong>`
        + (merged ? ` <span class="muted" title="${esc(pr.mergedAt)}">${esc(merged)}</span>` : "")
        + `<p class="muted">This is review history. The comments below keep the status they had when the pull request merged; moving them here does not mean a finding was fixed.`
        + `${unresolved ? ` ${unresolved} ${unresolved === 1 ? "was" : "were"} still unresolved.` : ""} Select comments and use Start follow-up to continue them as new draft comments in the current work.</p></div>`
        + `<h3>Comments (${threads.length})</h3>`
        + (threads.length ? threads.map(archivedThreadHtml).join("") : `<p class="muted">No comments existed when this pull request merged.</p>`)
        + `<h3 title="${esc(completion.deliveredRevisionId ? `Revision ${completion.deliveredRevisionId}` : "")}">Delivered diff</h3>`
        + `<p class="muted">The last revision this review captured before the merge${completion.deliveredRevisionId ? ` (${esc(completion.deliveredRevisionId)})` : ""}. Read-only.</p>`
        + diffHtml
        + `</section>`;
}

function followUpButtonHtml(): string {
    const selected = state.historySelection.size;
    return `<button class="primary" data-action="start-follow-up" title="Create draft comments in the current work that quote the selected comments. Nothing is sent until you send or submit them."${selected && !state.followingUp ? "" : " disabled"}>`
        + `${state.followingUp ? "Starting follow-up..." : `Start follow-up${selected ? ` (${selected})` : ""}`}</button>`;
}

function renderFollowUpButton(): void {
    const button = document.querySelector<HTMLElement>(`[data-action="start-follow-up"]`);
    if (button) button.outerHTML = followUpButtonHtml();
}

async function startFollowUp(): Promise<void> {
    const threadIds = [...state.historySelection];
    if (!threadIds.length || state.followingUp) return;
    state.followingUp = true;
    renderFollowUpButton();
    try {
        const res = await api("POST", "follow-up", { threadIds });
        const created = isRecord(res) && isStringArray(res.threadIds) ? res.threadIds.length : 0;
        state.historySelection.clear();
        toast(`Started ${created} follow-up ${created === 1 ? "draft" : "drafts"}. Send ${created === 1 ? "it" : "them"} when ready.`);
    } catch (error) {
        toast(errorMessage(error), true);
    } finally {
        state.followingUp = false;
        await loadState().catch(() => undefined);
    }
}

function historyView(): string {
    const completions = [...(state.review?.completions ?? [])].reverse();
    return `<div class="history-view"><div class="history-actions">`
        + `<h2>Review history</h2><span class="spacer"></span>${followUpButtonHtml()}</div>`
        + completions.map(historySectionHtml).join("")
        + `</div>`;
}

function overviewView(context: ThreadViewContext = threadViewContext("overview")): string {
    const r = state.review;
    if (!r) return "";
    const view = overviewViewModel(r, {
        fileCount: state.snapshot?.files.length,
        reportThreadIds: currentAgentReviews()?.reportThreadIds,
        linkedThreadId: state.view.type === "overview" ? state.view.linkedThreadId : undefined,
        hasOverviewDraft: hasComposerWork("overview:new"),
        context,
    });
    const { overall, unplaced, active, done } = view;
    const listRow = (t: ReviewThread) => {
        const last = t.messages[t.messages.length - 1];
        const lastUser = [...t.messages].reverse().find((m) => m.author === "user");
        const lastUserView = lastUser
            ? threadView(t, context).messages.find((message) => message.message === lastUser)
            : undefined;
        return `<div class="list-row"><span class="badge kind">${t.kind}</span>`
            + `<button class="link loc" data-action="jump" data-thread="${esc(t.threadId)}">${esc(locLabel(t))}</button>`
            + `<span class="snippet">${esc(last.author === "agent" ? "Copilot: " : "")}${esc(last.body.replace(/\s+/g, " ").slice(0, 160))}</span>`
            + (lastUserView ? deliveryHtml(lastUserView.delivery) : "")
            + `</div>`;
    };
    return emptyDiffHtml()
        + descriptionHtml(view)
        + (view.showDiscussion ? `<h2>Overall discussion</h2>` : "")
        + (view.showNoComments ? `<div class="empty">No overall comments yet.</div>` : overall.map((t) => threadHtml(t, context)).join(""))
        + (view.showComposer ? `<div class="thread">${composerHtml("overview:new", { kind: "overview", label: view.discussionLabel, placeholder: view.placeholder, alwaysOpen: true })}</div>` : "")
        + (unplaced.length ? `<h2>Comments outside the current diff (${unplaced.length})</h2>${unplaced.map((t) => threadHtml(t, context)).join("")}` : "")
        + (active ? `<h2>Active threads (${active.length})</h2><div class="card">${active.length ? active.map(listRow).join("") : `<div class="empty">No active threads. Select lines in a file to comment.</div>`}</div>` : "")
        + (done.length ? `<h2>Closed threads (${done.length})</h2>${done.map((t) => threadHtml(t, context)).join("")}` : "");
}

function lessonsEmptyHint(): string {
    return autoSaveLearnedRules()
        ? "Copilot saves reusable guidelines here when your feedback reveals a settled preference."
        : "Copilot proposes reusable guidelines when your feedback reveals a settled preference. Use Save guideline in the thread to save one.";
}

function lessonsView(): string {
    const lessons = state.review?.lessons ?? [];
    if (!lessons.length) return `<h2>Lessons learned</h2><div class="empty">${lessonsEmptyHint()}</div>`;
    const rows = [...lessons].reverse().map((l) => `<tr><td><span class="badge">${esc(l.scope)}</span></td><td>${lessonBadge(l)}</td><td>${inline(l.rule)}</td><td class="mono muted">${esc(l.savedTo ?? "")}</td><td><button class="link" data-action="jump" data-thread="${esc(l.threadId)}">thread</button><div class="muted">${esc(ago(l.createdAt))}</div></td></tr>`).join("");
    return `<h2>Lessons learned (${lessons.length})</h2><table class="lessons-table"><thead><tr><th>Scope</th><th>Status</th><th>Rule</th><th>Saved to</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

const IMAGE_SIDES = ["old", "new"] as const;
const IMAGE_MODES: readonly ImageMode[] = ["2-up", "swipe", "onion"];
const IMAGE_MODE_LABELS: Record<ImageMode, string> = { "2-up": "2-up", swipe: "Swipe", onion: "Onion skin" };
const DEFAULT_IMAGE_VIEW: ImageView = { mode: "2-up", split: 50, opacity: 50 };
// Start fetching an image this far before its block scrolls into view.
const IMAGE_PREFETCH_MARGIN = "600px";
let imageObserver: IntersectionObserver | null = null;

const imageView = (path: string): ImageView => state.imageViews.get(path) ?? DEFAULT_IMAGE_VIEW;
// Cached per path and side rather than per object ID alone: paths with identical bytes can be read from different
// working-tree files, so one path's failed request must not hide another's readable preview.
const imageKey = (path: string, side: DiffSide, oid: string) => `${side}:${oid}:${path}`;

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const [amount, unit] = bytes < 1024 * 1024 ? [bytes / 1024, "KB"] : [bytes / (1024 * 1024), "MB"];
    return `${amount < 10 ? amount.toFixed(1) : Math.round(amount)} ${unit}`;
}

function imageMeta(entry: Extract<ImageEntry, { status: "ready" }>): string {
    const size = formatBytes(entry.size);
    return entry.width && entry.height ? `${entry.width} × ${entry.height} px · ${size}` : size;
}

function revokeImageUrl(entry: ImageEntry | undefined): void {
    if (entry?.status === "ready" && entry.url.startsWith("blob:")) URL.revokeObjectURL(entry.url);
}

function pruneImages(snapshot: Snapshot | null): void {
    const referenced = new Set(snapshot?.files.flatMap((file) => IMAGE_SIDES.flatMap((side) => {
        const oid = file.imageSides?.[side];
        return oid ? [imageKey(file.path, side, oid)] : [];
    })));
    for (const [key, entry] of state.images) {
        // A failed image is retried after Refresh, which may have made its bytes readable again.
        if (referenced.has(key) && entry.status !== "failed") continue;
        revokeImageUrl(entry);
        state.images.delete(key);
    }
}

function readDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Unreadable image."));
        reader.onerror = () => reject(reader.error ?? new Error("Unreadable image."));
        reader.readAsDataURL(blob);
    });
}

async function fetchImage(revisionId: string, reviewId: string, path: string, side: DiffSide): Promise<ImageEntry> {
    let blob: Blob;
    try {
        const query = new URLSearchParams({ review: reviewId, path, side });
        const response = await fetch(`/api/diff-image/${encodeURIComponent(revisionId)}?${query}`, { headers: { "X-MR-Token": TOKEN } });
        if (!response.ok) {
            if (response.status === 403) return { status: "failed", reason: "Access denied. Reopen the canvas." };
            const body: unknown = response.status === 404 ? await response.json().catch(() => null) : null;
            const reason = isRecord(body) && isRecord(body.error) && typeof body.error.message === "string"
                ? body.error.message : `The provider could not serve the image (HTTP ${response.status}).`;
            return { status: "failed", reason };
        }
        blob = await response.blob();
    } catch {
        return { status: "failed", interrupted: true, reason: "Could not reach the review provider. Refresh or reopen the canvas." };
    }
    let url: string | undefined;
    try {
        // A same-origin blob: SVG opened in its own tab would run scripts as this page; a data: URL has an opaque origin.
        url = blob.type === "image/svg+xml" ? await readDataUrl(blob) : URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        await image.decode();
        return { status: "ready", url, size: blob.size, width: image.naturalWidth, height: image.naturalHeight };
    } catch {
        if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
        return { status: "failed", reason: "The browser could not decode the image." };
    }
}

async function loadImage(path: string, side: DiffSide, oid: string): Promise<void> {
    const revisionId = state.snapshot?.revisionId;
    const reviewId = state.review?.reviewId;
    const key = imageKey(path, side, oid);
    if (!revisionId || !reviewId || state.images.has(key)) return;
    const loading: ImageEntry = { status: "loading" };
    state.images.set(key, loading);
    const loaded = await fetchImage(revisionId, reviewId, path, side);
    // The review, revision or path moved on while this image loaded.
    if (state.images.get(key) !== loading) {
        revokeImageUrl(loaded);
        return;
    }
    state.images.set(key, loaded);
    repaintImageDiffs((file) => file.path === path);
}

function requestImages(block: Element): void {
    const path = block instanceof HTMLElement ? block.dataset.imagePath ?? "" : "";
    const file = fileOf(path);
    for (const side of IMAGE_SIDES) {
        const oid = file?.imageSides?.[side];
        if (oid) void loadImage(path, side, oid);
    }
}

// Rendered markup carries only object IDs; decoded URLs are attached afterwards, and missing images load as they near the viewport.
function paintImageDiffs(): void {
    for (const img of Array.from(document.querySelectorAll<HTMLImageElement>("img[data-image-key]"))) {
        const entry = state.images.get(img.dataset.imageKey ?? "");
        if (entry?.status === "ready" && img.getAttribute("src") !== entry.url) img.src = entry.url;
    }
    imageObserver?.disconnect();
    const pending = Array.from(document.querySelectorAll<HTMLElement>(".image-diff[data-image-pending]"));
    if (!pending.length) return;
    if (typeof IntersectionObserver !== "function") {
        pending.forEach(requestImages);
        return;
    }
    imageObserver ??= new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            imageObserver?.unobserve(entry.target);
            requestImages(entry.target);
        }
    }, { root: $("#main"), rootMargin: IMAGE_PREFETCH_MARGIN });
    for (const block of pending) imageObserver.observe(block);
}

function repaintImageDiffs(affects: (file: DiffFile) => boolean): void {
    let repainted = false;
    for (const block of Array.from(document.querySelectorAll<HTMLElement>(".image-diff[data-image-path]"))) {
        const file = fileOf(block.dataset.imagePath);
        if (!file || !affects(file)) continue;
        block.outerHTML = imageDiffHtml(file);
        repainted = true;
    }
    paintImageDiffs();
    if (repainted) {
        renderedMain = "";
        renderRuler();
    }
}

function imageDiffHtml(file: DiffFile): string {
    const sides = IMAGE_SIDES.filter((side) => file.imageSides?.[side]);
    if (!state.snapshot || !state.review || !sides.length) return "";
    const path = esc(file.path);
    const oidOf = (side: DiffSide) => file.imageSides?.[side] ?? "";
    const entryOf = (side: DiffSide) => state.images.get(imageKey(file.path, side, oidOf(side)));
    const entries = sides.map(entryOf);
    const attrs = `class="image-diff" data-image-path="${path}"${entries.some((entry) => !entry) ? " data-image-pending" : ""}`;
    if (entries.every((entry) => entry?.status === "failed")) {
        const reason = imageFailureView(sides, entryOf);
        const message = file.binary ? `${file.note ?? "Binary file not shown."} ${reason}` : reason;
        return `<div ${attrs}><div class="card muted">${esc(message)}</div></div>`;
    }
    const image = (side: DiffSide, style = "") => {
        const name = side === "old" ? file.oldPath ?? file.path : file.path;
        return `<img data-image-key="${esc(imageKey(file.path, side, oidOf(side)))}" alt="${esc(`${IMAGE_SIDE_LABELS[side]}: ${name}`)}"${style}>`;
    };
    const before = entryOf("old");
    const after = entryOf("new");
    const comparable = before?.status === "ready" && after?.status === "ready" && oidOf("old") !== oidOf("new")
        && before.width > 0 && before.height > 0 && after.width > 0 && after.height > 0;
    const view = imageView(file.path);
    const mode = comparable ? view.mode : "2-up";
    const modes = comparable
        ? `<span class="seg image-modes" role="group" aria-label="Image comparison">${IMAGE_MODES.map((m) =>
            `<button type="button" data-action="image-mode" data-path="${path}" data-mode="${m}" aria-pressed="${m === mode}">${IMAGE_MODE_LABELS[m]}</button>`).join("")}</span>`
        : "";
    if (!comparable || mode === "2-up") {
        const figures = sides.map((side) => {
            const entry = entryOf(side);
            const body = entry?.status === "ready" ? image(side)
                : `<p class="muted">${entry?.status === "failed" ? esc(imageFailureView([side], entryOf)) : "Loading preview…"}</p>`;
            const meta = entry?.status === "ready" ? ` <span class="image-meta">${esc(imageMeta(entry))}</span>` : "";
            return `<figure><figcaption class="${side}">${IMAGE_SIDE_LABELS[side]}${meta}</figcaption><div class="image-stage">${body}</div></figure>`;
        });
        return `<div ${attrs}>${modes}<div class="image-sides">${figures.join("")}</div></div>`;
    }
    // Both layers share one stage sized to the larger image, so pixels at the same position line up.
    const width = Math.max(before.width, after.width);
    const height = Math.max(before.height, after.height);
    const layer = (side: DiffSide, entry: Extract<ImageEntry, { status: "ready" }>) =>
        `<div class="image-layer ${side}">${image(side, ` style="width:${(entry.width / width) * 100}%"`)}</div>`;
    const stage = `--split:${view.split}%;--opacity:${view.opacity};aspect-ratio:${width} / ${height};width:min(100%, ${width}px, calc(50vh * ${width} / ${height}))`;
    const swipe = mode === "swipe"
        ? `<div class="image-divider" aria-hidden="true"></div><input type="range" class="image-swipe" min="0" max="100" value="${view.split}" aria-label="Swipe position: Before shows left of the divider, After right of it" data-image-control="split" data-path="${path}">`
        : "";
    const onion = mode === "onion"
        ? `<label class="image-opacity"><span>Before</span><input type="range" min="0" max="100" value="${view.opacity}" aria-label="After image opacity" data-image-control="opacity" data-path="${path}"><span>After</span></label>`
        : "";
    const legend = `<div class="image-legend">${IMAGE_SIDES.map((side) =>
        `<span><span class="image-side-label ${side}">${IMAGE_SIDE_LABELS[side]}</span> ${esc(imageMeta(side === "old" ? before : after))}</span>`).join("")}</div>`;
    return `<div ${attrs}>${modes}<div class="image-compare ${mode}" style="${stage}">${layer("old", before)}${layer("new", after)}${swipe}</div>${onion}${legend}</div>`;
}

function fileView(
    file: DiffFile,
    { stacked = false, folded = false, counts }: { stacked?: boolean; folded?: boolean; counts?: DiscussionCounts } = {},
    context: ThreadViewContext = threadViewContext("file"),
): string {
    const threads = (state.review?.threads ?? []).filter((t) => t.kind !== "overview" && t.location?.path === file.path);
    const placed = new Map<string, ReviewThread[]>();
    const unplaced: ReviewThread[] = [];
    for (const t of threads) {
        const p = placeThread(t, file);
        if (!p) {
            unplaced.push(t);
            continue;
        }
        const key = p.where === "file" ? "file" : p.where === "hunk" ? `h${p.hunk}` : `r${p.hunk}:${p.row}`;
        if (!placed.has(key)) placed.set(key, []);
        placed.get(key)?.push(t);
    }
    const highlighted = new Set();
    for (const t of threads) {
        if (t.kind !== "line" || t.status !== "active" || !t.location || t.location.state === "outdated"
            || t.location.startLine === undefined || t.location.endLine === undefined) continue;
        for (let n = t.location.startLine; n <= t.location.endLine; n++) highlighted.add(`${t.location.side}:${n}`);
    }

    const letter = STATUS_LETTER[file.status] ?? "M";
    const fileKey = `file:${file.path}`;
    const pathHtml = stacked
        ? `<button class="link path-link" data-action="nav" data-view="file" data-path="${esc(file.path)}" title="Open only this file">${esc(file.path)}</button>`
        : esc(file.path);
    const html = [`<section class="file-section" data-file="${esc(file.path)}">`,
        `<div class="file-head${stacked ? " stacked" : ""}">`
        + (stacked ? `<span class="twisty${folded ? "" : " open"}" data-action="fold-file" data-path="${esc(file.path)}" title="${folded ? "Show diff" : "Hide diff"}">${CHEVRON}</span>` : "")
        + `<span class="status-letter ${letter}">${letter}</span><span class="path">${pathHtml}${file.oldPath && file.oldPath !== file.path ? ` <span class="muted">(from ${esc(file.oldPath)})</span>` : ""}${file.untracked ? ` <span class="badge">untracked</span>` : ""}</span>`
        + (stacked && folded ? discussionCountsHtml(counts) : "")
        + fileStatHtml(file)
        + revealButtonHtml(file.path, "head")
        + `<button data-action="open" data-key="${esc(fileKey)}" data-path="${esc(file.path)}">Comment on file</button></div>`];
    if (folded) {
        html.push(`</section>`);
        return html.join("");
    }
    // An unsent comment from an earlier diff stays in its place while its file, change or line is still shown.
    const pinnedHere = new Map<string, string[]>();
    for (const [key, options] of pinnedComposers) {
        if (options.path !== file.path) continue;
        const where = options.kind === "file" ? "file"
            : options.kind === "change" && options.change ? findChange(options.change, file.hunks, diffBase())
            : options.kind === "line" && options.line ? findLine(options.line, file.hunks, diffBase()) : null;
        if (!where) continue;
        pinnedHere.set(where, [...pinnedHere.get(where) ?? [], key]);
        inlinePinnedComposers.add(key);
    }
    const pinnedHtml = (where: string) => (pinnedHere.get(where) ?? []).map((key) => pinnedComposerHtml(key, pinnedComposers.get(key) ?? {}, true)).join("");
    html.push((placed.get("file") ?? []).map((t) => threadHtml(t, context)).join(""));
    if (file.oldMode !== file.newMode && (file.oldMode || file.newMode)) {
        html.push(`<div class="card muted">File mode: ${esc(file.oldMode ?? "(absent)")} to ${esc(file.newMode ?? "(absent)")}${file.typeChanged ? " (file type changed)" : ""}</div>`);
    }
    html.push(pinnedHtml("file"));
    if (state.open.has(fileKey) || getDraft(fileKey) || state.pending.has(fileKey)) {
        html.push(`<div class="thread">${composerHtml(fileKey, { kind: "file", path: file.path, label: `Comment on ${file.path}`, alwaysOpen: true })}</div>`);
    }
    if (file.binary) html.push(imageDiffHtml(file) || `<div class="card muted">${esc(file.note ?? "Binary file not shown.")}</div>`);
    else {
        if (!file.hunks.length) html.push(`<div class="card muted">No textual changes.</div>`);
        html.push(imageDiffHtml(file));
    }
    if (!stacked && !file.full && needsContent(file)) {
        const entry = contentEntry(file);
        const why = entry.status === "unavailable"
            ? ({ stale: "the working tree changed since this revision; Refresh to see the full file", "too-large": "the file is too large", missing: "the file is missing from the working tree", "base-unavailable": "the base revision cannot be read" } as Record<string, string>)[entry.reason ?? ""] ?? entry.reason
            : "";
        const note = entry.status === "loading" ? "Loading full file…"
            : entry.status === "ready" ? "Showing changes only until the current line selection is closed."
            : `Showing changes only: ${esc(why)}.`;
        html.push(`<div class="muted full-note">${note}</div>`);
    }

    const sel = state.selection?.path === file.path ? state.selection : null;
    const selRange = sel ? selectionRange(file, sel) : null;
    const lineKey = selRange ? lineComposerKey(file.path, selRange) : "";
    const drafts = lineDraftRows(file.path, lineKey, composerContexts, hasComposerWork);
    const syntax = highlightFile(file);
    html.push(`<div class="diff${file.full ? " full" : ""}">`);
    file.hunks.forEach((hunk: DiffHunk, h: number) => {
        const range = hunk.gap ? null : hunkAnchorRange(hunk);
        const changeKey = range ? `change:${file.path}:${range.side}:${range.startLine}-${range.endLine}` : null;
        if (!hunk.gap) {
            html.push(file.full
                ? `<div class="hunk-head change-bar"><span class="h muted">Change ${esc(lineLabel(range ?? {}))}</span>${range ? `<button data-action="open" data-key="${esc(changeKey)}">Discuss this change</button>` : ""}</div>`
                : `<div class="hunk-head"><span class="h" title="${esc(hunk.header)}">${esc(hunk.header)}</span>${range ? `<button data-action="open" data-key="${esc(changeKey)}">Discuss this change</button>` : ""}</div>`);
        }
        const hunkThreads = placed.get(`h${h}`) ?? [];
        const hunkPinned = pinnedHtml(`h${h}`);
        const showChangeComposer = Boolean(range && changeKey && (state.open.has(changeKey) || getDraft(changeKey) || state.pending.has(changeKey)));
        if (hunkThreads.length || hunkPinned || showChangeComposer) {
            html.push(`<div class="hunk-threads">${hunkThreads.map((t) => threadHtml(t, context)).join("")}${hunkPinned}`
                + (showChangeComposer && range && changeKey ? `<div class="thread">${composerHtml(changeKey, { kind: "change", path: file.path, side: range.side, startLine: range.startLine, endLine: range.endLine, label: `Discuss this change (${range.side === "old" ? "old " : ""}${lineLabel(range)})`, alwaysOpen: true })}</div>` : "")
                + `</div>`);
        }
        html.push(`<table class="rows"><colgroup><col style="width:52px"><col style="width:52px"><col style="width:22px"><col></colgroup><tbody>`);
        hunk.rows.forEach((row: DiffRow, i: number) => {
            const selected = sel && sel.hunk === h && i >= sel.from && i <= sel.to;
            const hl = (row.n != null && highlighted.has(`new:${row.n}`)) || (row.t === "del" && highlighted.has(`old:${row.o}`));
            const prefix = row.t === "add" ? "+" : row.t === "del" ? "-" : " ";
            html.push(`<tr class="row ${row.t}${selected ? " sel" : ""}${hl ? " hl" : ""}" data-h="${h}" data-i="${i}">`
                + `<td class="ln">${row.o ?? ""}</td><td class="ln">${row.n ?? ""}</td><td class="gut"><span>+</span></td>`
                + `<td class="code" data-p="${prefix}">${syntax[h][i]}</td></tr>`);
            if (row.noNewlineAtEnd) {
                const side = row.t === "del" ? "old side" : row.t === "add" ? "new side" : "both sides";
                html.push(`<tr class="eof-note"><td colspan="3"></td><td>\\ No newline at end of file (${side})</td></tr>`);
            }
            const rowThreads = placed.get(`r${h}:${i}`) ?? [];
            const rowPinned = pinnedHtml(`r${h}:${i}`);
            const rowDrafts = drafts.size ? drafts.get(row.t === "del" ? `old:${row.o}` : `new:${row.n}`) : undefined;
            const composerHere = Boolean(sel && selRange && !state.dragging && sel.hunk === h && sel.to === i);
            if (rowThreads.length || rowPinned || rowDrafts || (composerHere && selRange)) {
                html.push(`<tr class="inline"><td colspan="4">${rowThreads.map((t) => threadHtml(t, context)).join("")}${rowPinned}`
                    + (rowDrafts ?? []).map(key => `<div class="thread">${composerHtml(key, { ...composerContexts.get(key), resumed: true })}</div>`).join("")
                    + (composerHere && selRange ? `<div class="thread">${composerHtml(lineKey, { kind: "line", path: file.path, ...selRange, line: linePlace(file.hunks, h, i, diffBase()), label: `Comment on ${selRange.side === "old" ? "old " : ""}${lineLabel(selRange)}`, alwaysOpen: true })}</div>` : "")
                    + `</td></tr>`);
            }
        });
        html.push(`</tbody></table>`);
    });
    html.push(`</div>`);
    if (unplaced.length) {
        html.push(`<h2>Comments outside the current diff (${unplaced.length})</h2>${unplaced.map((t) => threadHtml(t, context)).join("")}`);
    }
    html.push(`</section>`);
    return html.join("");
}

// Folder selection shows every changed file under it, stacked, like ADO's Files tab.
// Past a row budget, files start folded so huge folders stay responsive.
function folderView(dir: string, context: ThreadViewContext = threadViewContext("folder")): string {
    const files = filesUnder(dir);
    const reviews = currentAgentReviews();
    const counts = state.review && reviews ? sidebarCounts(state.review.threads, reviews.outstanding, reviews.reportThreadIds, isPlaced).files : null;
    const adds = files.reduce((s, f) => s + f.additions, 0);
    const dels = files.reduce((s, f) => s + f.deletions, 0);
    const html = [`<div class="folder-head">${FOLDER_ICON}<span class="path">${esc(dir === "" ? repoName() : dir)}</span>`
        + `<span class="muted">${files.length} file${files.length === 1 ? "" : "s"}</span>`
        + `<span class="stat">${lineStatHtml(adds, dels)}</span>`
        + `<span class="spacer"></span><button class="link" data-action="fold-all" data-fold="1">Collapse all</button><button class="link" data-action="fold-all" data-fold="0">Expand all</button></div>`];
    let rows = 0;
    for (const f of files) {
        const size = f.hunks.reduce((s, h) => s + h.rows.length, 0);
        const folded = state.fileFold.has(f.path) ? state.fileFold.get(f.path) : rows + size > FOLDER_VIEW_ROW_BUDGET && rows > 0;
        if (!folded) rows += size;
        html.push(fileView(f, { stacked: true, folded, counts: counts?.get(f.path) }, context));
    }
    return html.join("");
}

// ---------- Actions ----------

let toastTimer: number | undefined;
function toast(text: string, error = false): void {
    const el = $("#toast");
    if (!el) return;
    el.textContent = text;
    el.className = error ? "error" : "";
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        el.hidden = true;
    }, error ? 6000 : 2500);
}

function navigate(view: View): void {
    state.view = view;
    state.selection = null;
    state.pendingJump = null;
    if (view.type === "file" || view.type === "folder") expandAncestors(view.path);
    saveView();
    render();
    const main = $("#main");
    if (main) main.scrollTop = 0;
}

function focusComposer(key: string): void {
    const el = document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(key)}"]`);
    if (el) {
        el.focus();
        el.scrollIntoView({ block: "nearest" });
    }
}

// A control inside a closed fold cannot take focus, so the summary of its outermost closed fold takes it instead,
// e.g. after resolving an agent finding moves it into its run's folded closed comments.
function focusShown(el: HTMLElement | null): void {
    let target = el;
    for (let fold = el?.closest<HTMLDetailsElement>("details:not([open])"); fold; fold = fold.parentElement?.closest<HTMLDetailsElement>("details:not([open])")) {
        target = fold.querySelector<HTMLElement>(":scope > summary");
    }
    target?.focus();
}

function jumpToThread(threadId: string): void {
    const review = state.review;
    if (!review) return;
    const t = review.threads.find((x) => x.threadId === threadId);
    if (!t) {
        if (state.archived.some((x) => x.threadId === threadId)) {
            navigate({ type: "history" });
            state.pendingJump = threadId;
            revealPendingJump();
        }
        return;
    }
    state.collapsedThreads.delete(threadId);
    if (t.status !== "active" || t.location?.state === "outdated") state.expanded.add(threadId);
    const reportRun = currentAgentReviews()?.runs.find((r) => r.report?.threadId === threadId);
    if (reportRun) {
        Object.assign(agentRunState, { runId: reportRun.run.runId, filter: "all", model: "", selected: "" });
        navigate({ type: "agent-comments" });
        state.pendingJump = threadId;
        revealPendingJump();
        return;
    }
    const path = t.location?.path;
    const inFile = t.kind !== "overview" && isPlaced(t) && fileOf(path);
    const unplacedInFile = t.kind !== "overview" && !isPlaced(t) && fileOf(t.location?.path);
    if ((inFile || unplacedInFile) && path && state.view.type === "folder" && inDir(path, state.view.path)) {
        state.view.linkedThreadId = threadId;
        state.fileFold.set(path, false);
        render();
    } else {
        navigate((inFile || unplacedInFile) && path
            ? { type: "file", path, linkedThreadId: threadId }
            : { type: "overview", linkedThreadId: threadId });
    }
    state.pendingJump = threadId;
    revealPendingJump();
}

// Scrolls to a jumped-to thread; retried after the full file loads, since it may move or appear then.
function revealPendingJump(): void {
    const threadId = state.pendingJump;
    if (!threadId) return;
    const el = document.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`);
    if (el) {
        el.scrollIntoView({ block: "center" });
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 1600);
    }
    const loading = state.view.type === "file" && [...state.content.values()].some((e) => e.status === "loading");
    if (!loading) state.pendingJump = null;
}

function closeComposer(key: string, discard: boolean): void {
    pinnedComposers.delete(key);
    composerContexts.delete(key);
    if (discard) {
        setDraft(key, "");
        setDraftImages(key, []);
        imageUploads.delete(key);
    }
    state.open.delete(key);
    state.pending.delete(key);
    persistPinnedComposers();
    clearMatchingSelection(key);
    if (document.activeElement instanceof HTMLElement && document.activeElement.dataset.composer === key) document.activeElement.blur();
    render();
}

// The composer's default action: undefined lets the server apply the delivery mode; otherwise the comment is held as a draft.
function defaultDraft(): boolean | undefined {
    return deliveryMode() === "immediate" ? undefined : true;
}

async function submit(key: string, draft: boolean | undefined = defaultDraft()): Promise<void> {
    const review = state.review;
    if (!review) return;
    const box = document.querySelector<HTMLElement>(`.composer[data-key="${CSS.escape(key)}"]`);
    const textarea = box?.querySelector<HTMLTextAreaElement>("textarea");
    if (!box || !textarea) return;
    const body = textarea.value.trim();
    const imageIds = getDraftImages(key);
    if (imageUploads.has(key) || state.pending.get(key)?.sending) return;
    if (!body && !imageIds.length) {
        textarea.focus();
        return;
    }
    setDraft(key, textarea.value);
    const pending = state.pending.get(key) ?? { clientRequestId: uuid() };
    pending.sending = true;
    pending.error = null;
    state.pending.set(key, pending);
    const submittedKey = () => state.review?.reviewId === review.reviewId
        ? [...state.pending].find(([, entry]) => entry === pending)?.[0]
        : undefined;
    render();
    try {
        let res: unknown;
        const hold = draft === undefined ? {} : { draft };
        if (key.startsWith("reply:")) {
            res = await api("POST", `threads/${encodeURIComponent(key.slice(6))}/messages`, { body, imageIds, clientRequestId: pending.clientRequestId, descriptionVersion: review.description?.version ?? 0, ...hold });
        } else {
            const d = box.dataset;
            res = await api("POST", "threads", {
                kind: d.kind,
                path: d.path,
                side: d.side,
                startLine: d.start ? Number(d.start) : undefined,
                endLine: d.end ? Number(d.end) : undefined,
                revisionId: d.revision || review.currentRevisionId,
                descriptionVersion: review.description?.version ?? 0,
                body,
                imageIds,
                clientRequestId: pending.clientRequestId,
                ...hold,
            });
        }
        const sentKey = submittedKey();
        if (sentKey === undefined) return;
        setDraft(sentKey, "");
        setDraftImages(sentKey, []);
        pinnedComposers.delete(sentKey);
        composerContexts.delete(sentKey);
        state.pending.delete(sentKey);
        state.open.delete(sentKey);
        persistPinnedComposers();
        clearMatchingSelection(sentKey);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        await loadState();
        if (isRecord(res) && typeof res.threadId === "string" && !key.startsWith("reply:")) {
            const el = document.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(res.threadId)}"]`);
            el?.classList.add("flash");
            setTimeout(() => el?.classList.remove("flash"), 1600);
        }
    } catch (err: unknown) {
        if (submittedKey() === undefined) return;
        pending.sending = false;
        pending.error = errorMessage(err);
        render();
    }
}

function dataValue(element: HTMLElement, name: string): string {
    return element.dataset[name] ?? "";
}

async function onClick(e: MouseEvent): Promise<void> {
    if (!(e.target instanceof Element)) return;
    if (fileMenu && !e.target.closest('#file-menu, [data-action="file-menu"]')) closeFileMenu(false);
    if (e.type !== "auxclick" && state.agentActivityOpen && !e.target.closest('[data-action="agent-activity-toggle"], #agent-activity-layer')) closeAgentActivity(false);
    const externalLink = e.target.closest<HTMLAnchorElement>("a[data-external-link][href]");
    if (externalLink?.tagName === "A") {
        e.preventDefault();
        try {
            await api("POST", "open-comment-link", { url: externalLink.href });
        } catch (error) {
            toast(errorMessage(error), true);
        }
        return;
    }
    if (e.type === "auxclick") return;
    const target = e.target.closest<HTMLElement>("[data-action]");
    if (!target || target instanceof HTMLSelectElement) return;
    const value = (name: string) => dataValue(target, name);
    const action = value("action");
    try {
        if (action.startsWith("agent-run-")) {
            updateAgentRun(action.slice(10), value("value"));
            return;
        }
        switch (action) {
            case "remove-image": {
                const key = value("key");
                setDraftImages(key, getDraftImages(key).filter((id) => id !== value("image")));
                render();
                focusComposer(key);
                break;
            }
            case "review-command": {
                const textarea = target.closest(".composer")?.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
                if (textarea && REVIEW_COMMANDS.some(({ name }) => name === target.dataset.command)) {
                    textarea.value = `/${target.dataset.command} `;
                    textarea.focus();
                    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
                    textarea.dispatchEvent(new Event("input", { bubbles: true }));
                }
                break;
            }
            case "agent-review":
                await runAgentReview();
                break;
            case "agent-review-configure":
                openAgentReview("agent-review-configure");
                break;
            case "agent-review-save-defaults":
                await startAgentReview(true);
                break;
            case "agent-review-apply-skills":
                applyReviewSkills();
                break;
            case "agent-review-start":
                await startAgentReview();
                break;
            case "agent-review-stop":
                await api("POST", `agent-reviews/${encodeURIComponent(value("run"))}/stop`, {});
                await loadState();
                break;
            case "agent-activity-toggle":
                if (state.agentActivityOpen) closeAgentActivity(true);
                else openAgentActivity();
                break;
            case "agent-activity-close":
                closeAgentActivity(true);
                break;
            case "agent-activity-details":
                closeAgentActivity(true);
                navigate({ type: "agent-comments" });
                break;
            case "discuss-finding":
                state.collapsedThreads.delete(value("thread"));
                state.expanded.add(value("thread"));
                state.open.add(`reply:${value("thread")}`);
                if (state.view.type === "agent-comments") agentRunState.selected = value("thread");
                render();
                focusComposer(`reply:${value("thread")}`);
                break;
            case "approve-finding": {
                const id = value("thread");
                const revalidate = value("revalidate") === "true";
                const review = state.review;
                if (!review || !id) break;
                if (state.approving.has(id)) break;
                state.approving.add(id);
                render();
                try {
                    const res = await api("POST", `threads/${encodeURIComponent(id)}/approve`, { revisionId: review.currentRevisionId, ...(revalidate ? { revalidate: true } : {}) });
                    const message = isRecord(res) && typeof res.error === "string" ? res.error : null;
                    toast(message ? `Approved, but delivery failed: ${message}. Retry in the thread.`
                        : revalidate ? "Sent to the coding agent to recheck before applying" : "Approved and sent to the coding agent", Boolean(message));
                } finally {
                    state.approving.delete(id);
                    await loadState();
                }
                break;
            }
            case "agent-apply-findings": {
                const review = state.review;
                const detail = review ? agentRunView(review, agentRunState, hasDraftReply).detail : null;
                const ids = detail?.run.runId === value("run") ? (detail.nextStep?.ready ?? []).filter((id) => !state.approving.has(id)) : [];
                if (!review || !ids.length) break;
                ids.forEach((id) => state.approving.add(id));
                render();
                let rejected = 0;
                let undelivered = 0;
                let problem = "";
                try {
                    for (const id of ids) {
                        try {
                            const res = await api("POST", `threads/${encodeURIComponent(id)}/approve`, {
                                revisionId: review.currentRevisionId,
                                ...(detail?.nextStep?.recheck.includes(id) ? { revalidate: true } : {}),
                            });
                            if (isRecord(res) && typeof res.error === "string") {
                                undelivered++;
                                problem ||= res.error;
                            }
                        } catch (err: unknown) {
                            rejected++;
                            problem ||= errorMessage(err);
                        }
                    }
                } finally {
                    ids.forEach((id) => state.approving.delete(id));
                    await loadState();
                }
                const approved = ids.length - rejected;
                toast(rejected || undelivered
                    ? `Approved ${approved} of ${ids.length}${undelivered ? `; ${undelivered} not delivered` : ""}${rejected ? `; ${rejected} rejected` : ""}: ${problem}. Retry in the thread.`
                    : `Approved ${countOf(approved, "finding")} and sent them to the coding agent.`, Boolean(rejected || undelivered));
                break;
            }
            case "agent-auto-apply": {
                const defaults = state.agentReviewSettings;
                if (!defaults || defaults.triageMode === "auto" || defaults.triageMode === "required") break;
                state.agentReviewSettings = await settingsApi.updateAgentReview({ ...defaults, triageMode: "auto" });
                state.agentReviewSettingsError = "";
                render();
                toast("New reviews will apply consensus fixes automatically. This review is unchanged.");
                break;
            }
            case "rate-finding": {
                const threadId = value("thread");
                const usefulness = value("usefulness");
                if (threadId && (usefulness === "useful" || usefulness === "not-useful")) {
                    await setFindingUsefulness(threadId, usefulness);
                }
                break;
            }
            case "thread-status": {
                const id = value("thread");
                const status = value("status");
                if (!id || !isThreadStatus(status)) break;
                await setThreadStatus(id, status);
                // Re-rendering dropped focus from the button. Put it back on the thread unless the user moved it
                // while the save was pending. A placed thread reactivated from Overview becomes an Active threads link.
                if (document.activeElement && document.activeElement !== document.body) break;
                const thread = `[data-thread-id="${CSS.escape(id)}"]`;
                focusShown(document.querySelector<HTMLElement>(`${thread}:not(.collapsed) [data-action="thread-status"]`)
                    ?? document.querySelector<HTMLElement>(`${thread} [data-action="toggle"]`)
                    ?? document.querySelector<HTMLElement>(`.ar-issue[data-value="${CSS.escape(id)}"]`)
                    ?? document.querySelector<HTMLElement>(`.list-row [data-action="jump"][data-thread="${CSS.escape(id)}"]`));
                break;
            }
            case "discuss-description":
                focusComposer("overview:new");
                break;
            case "nav": {
                const view = value("view");
                const path = value("path");
                if (view === "folder" && state.view.type === "folder" && state.view.path === path) {
                    setDirCollapsed(path, !collapsedDirs().has(path));
                    render();
                } else {
                    if (view === "file" || view === "folder") navigate({ type: view, path });
                    else if (view === "overview" || view === "lessons" || view === "agent-comments" || view === "history") navigate({ type: view });
                }
                break;
            }
            case "fold":
                setDirCollapsed(value("path"), !collapsedDirs().has(value("path")));
                render();
                break;
            case "reveal-file": {
                const path = value("path");
                const res = await api("POST", "reveal-file", { path });
                if (isRecord(res) && res.selected === false) toast(`${path} is not on disk, so its nearest folder was opened.`);
                break;
            }
            case "fold-tree":
                setAllDirsCollapsed(value("fold") === "1");
                render();
                break;
            case "fold-file": {
                const path = value("path");
                state.fileFold.set(path, target.classList.contains("open"));
                render();
                document.querySelector<HTMLElement>(`.file-section[data-file="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" });
                break;
            }
            case "image-mode": {
                const path = value("path");
                const mode = IMAGE_MODES.find((m) => m === value("mode"));
                if (!mode) break;
                state.imageViews.set(path, { ...imageView(path), mode });
                repaintImageDiffs((file) => file.path === path);
                document.querySelector<HTMLElement>(`.image-diff[data-image-path="${CSS.escape(path)}"] [data-action="image-mode"][data-mode="${mode}"]`)?.focus();
                break;
            }
            case "fold-all":
                for (const f of filesUnder(state.view.type === "folder" ? state.view.path : "")) state.fileFold.set(f.path, value("fold") === "1");
                render();
                break;
            case "refresh":
                target.setAttribute("disabled", "");
                await refreshReview();
                toast("Refreshed from the working tree");
                break;
            case "open":
                if (value("path")) state.fileFold.set(value("path"), false);
                state.open.add(value("key"));
                render();
                focusComposer(value("key"));
                break;
            case "cancel":
                closeComposer(value("key"), true);
                break;
            case "submit": {
                const flag = value("draft");
                await submit(value("key"), flag === "1" ? true : flag === "0" ? false : defaultDraft());
                break;
            }
            case "retry":
                await api("POST", `messages/${encodeURIComponent(value("message"))}/retry`, {});
                await loadState();
                toast("Sent to Copilot again");
                break;
            case "send-draft": {
                const res = await api("POST", `messages/${encodeURIComponent(value("message"))}/send`, {});
                await loadState();
                const message = isRecord(res) && typeof res.error === "string" ? res.error : null;
                toast(message ?? "Sent to Copilot", Boolean(message));
                break;
            }
            case "discard-draft":
                await api("POST", `messages/${encodeURIComponent(value("message"))}/discard`, {});
                await loadState();
                toast("Draft discarded");
                break;
            case "submit-review": {
                if (state.submitting) break;
                state.submitting = true;
                renderTop();
                try {
                    const res = await api("POST", "submit", {});
                    const submitted = isRecord(res) && typeof res.submitted === "number" ? res.submitted : 0;
                    const error = isRecord(res) && typeof res.error === "string" ? res.error : null;
                    if (error) toast(error, true);
                    else toast(`Sent ${submitted} ${submitted === 1 ? "comment" : "comments"} to Copilot`);
                } finally {
                    state.submitting = false;
                    await loadState();
                }
                break;
            }
            case "delivery-choose": {
                const mode = value("mode");
                if (mode !== "immediate" && mode !== "batch") break;
                const res = await api("POST", "delivery", { mode });
                await loadState();
                const submitted = isRecord(res) && typeof res.submitted === "number" ? res.submitted : 0;
                const error = isRecord(res) && typeof res.error === "string" ? res.error : null;
                const drafts = `${submitted} waiting ${submitted === 1 ? "draft" : "drafts"}`;
                if (error) toast(`Sending each comment now, but ${drafts} could not be sent: ${error}`, true);
                else toast(mode === "immediate"
                    ? (submitted ? `Sending each comment now. Sent ${drafts}.` : "Sending each comment now")
                    : "Batching comments. Submit the review when you are done.");
                break;
            }
            case "delivery-reask":
                await api("POST", "delivery", { mode: null });
                await loadState();
                break;
            case "toggle": {
                const id = value("thread");
                const thread = state.review?.threads.find((t) => t.threadId === id);
                if (!thread) break;
                if (threadCollapsed(thread)) {
                    state.collapsedThreads.delete(id);
                    state.expanded.add(id);
                } else {
                    state.expanded.delete(id);
                    if (!threadDefaultsCollapsed(thread)) state.collapsedThreads.add(id);
                }
                render();
                break;
            }
            case "jump":
                jumpToThread(value("thread"));
                break;
            case "history-select":
                if (target instanceof HTMLInputElement) {
                    if (target.checked) state.historySelection.add(value("thread"));
                    else state.historySelection.delete(value("thread"));
                    renderFollowUpButton();
                }
                break;
            case "start-follow-up":
                await startFollowUp();
                break;
            case "file-menu": {
                const next = value("menu") === "filter" ? "filter" : "comparison";
                if (fileMenu === next) closeFileMenu(true);
                else {
                    fileMenu = next;
                    if (historyError) historyRequest = null;
                    renderSide();
                }
                break;
            }
            case "file-close":
                closeFileMenu(true);
                break;
            case "file-clear":
                fileFilters = { ...emptyFilters };
                if (fileMenu) requiredElement("#file-menu").hidden = true;
                renderSide();
                break;
            case "file-choice":
                fileChoice = value("choice");
                closeFileMenu(true);
                renderSide();
                break;
            case "scope":
                {
                    const scope = value("scope");
                    closeFileMenu(true);
                    if (scope === scopeOf(state.review) && fileChoice) {
                        fileChoice = "";
                        renderSide();
                    } else if (scope === "all" || scope === "pending") await switchScope(scope);
                }
                break;
            case "review-skills-refresh":
                await refreshReviewSkills();
                break;
            case "review-tab":
                if (state.dialog?.type === "agent-review" && state.dialog.tab !== value("tab")) {
                    state.dialog.tab = value("tab") === "skills" ? "skills" : "general";
                    renderDialog();
                    focusIn(`#dialog [data-action="review-tab"][data-tab="${state.dialog.tab}"]`);
                }
                break;
            case "configure":
            case "configure-parallelism":
                openConfigure(action);
                break;
            case "dialog-cancel":
                closeConfigure();
                break;
            case "dialog-backdrop":
                if (e.target === target) closeConfigure();
                break;
            case "dialog-save":
                await saveConfigure();
                break;
            case "mapping-add":
                if (state.dialog?.type === "configure") {
                    state.dialog.instructionMappings.push({ pathPrefix: "", instructionRoot: "", splitLanguageSpecific: true });
                    renderDialog();
                    focusIn(`#dialog input[name="mapping-prefix"][data-index="${state.dialog.instructionMappings.length - 1}"]`);
                }
                break;
            case "mapping-remove":
                if (state.dialog?.type === "configure") {
                    const index = Number(value("index"));
                    if (Number.isInteger(index) && index >= 0 && index < state.dialog.instructionMappings.length) {
                        state.dialog.instructionMappings.splice(index, 1);
                        renderDialog();
                        focusIn('#dialog [data-action="mapping-add"]');
                    }
                }
                break;
            case "learning-set":
                if (value("enabled") === "true" || value("enabled") === "false") {
                    await updateSettings({ autoSaveLearnedRules: value("enabled") === "true" });
                    toast(autoSaveLabel());
                }
                break;
            case "save-lesson":
                {
                    const lessonId = value("lesson");
                    const candidate = target.closest<HTMLElement>("[data-lesson-form]");
                    const form = candidate?.dataset?.lessonForm ? candidate : null;
                    const renderedProposal = form
                        ? { rule: dataValue(form, "rule"), scope: dataValue(form, "scope") }
                        : { rule: value("rule"), scope: value("scope") };
                    let proposal: unknown;
                    if (form) {
                        const currentKey = JSON.stringify(destinationFormProposal(form));
                        const previewIsCurrent = form.dataset.destinationPreviewState === "ready"
                            && form.dataset.destinationPreviewKey === currentKey;
                        if (!previewIsCurrent) {
                            const resolved = await updateDestinationPreview(form);
                            if (!resolved) {
                                toast("Could not resolve the actual repository destination. Review the error above before saving.", true);
                                break;
                            }
                            const latestKey = JSON.stringify(destinationFormProposal(form));
                            if (form.dataset.destinationPreviewState !== "ready" || form.dataset.destinationPreviewKey !== latestKey) {
                                toast("The destination changed while it was resolving. Review the updated preview, then confirm the save.");
                            } else {
                                toast("Destination preview updated. Review it, then confirm the save.");
                            }
                            break;
                        }
                        const resolved = await updateDestinationPreview(form);
                        if (!resolved) {
                            toast("Could not resolve the actual repository destination. Review the error above before saving.", true);
                            break;
                        }
                        proposal = {
                            ...renderedProposal, ...destinationFormProposal(form),
                            expectedSavedTo: resolved.savedTo,
                            ...(form.dataset.moveFrom ? { moveFrom: form.dataset.moveFrom } : {}),
                            ...(form.dataset.expectedMappings ? { expectedInstructionMappings: JSON.parse(form.dataset.expectedMappings) as unknown } : {}),
                        };
                    } else {
                        proposal = JSON.parse(value("proposal"));
                    }
                    const result: unknown = await api("POST", `lessons/${encodeURIComponent(lessonId)}/save`, proposal);
                    await loadState();
                    toast(isRecord(result) && result.status === "saved" ? "Guideline saved." : "Guideline remains proposed; review its destination and try again.", !(isRecord(result) && result.status === "saved"));
                }
                break;
            case "learning-dismiss":
                await updateSettings({ dismissed: true });
                break;
            default:
                break;
        }
    } catch (err: unknown) {
        if (action === "refresh") target.removeAttribute("disabled");
        else {
            if (action === "save-lesson") {
                const candidate = target.closest<HTMLElement>("[data-lesson-form]");
                if (candidate?.dataset?.lessonForm) {
                    destinationPreviewRequests.delete(candidate);
                    await updateDestinationPreview(candidate);
                    await refreshDestinationAfterFailedSave(candidate).catch(() => undefined);
                }
            }
            toast(errorMessage(err), true);
        }
    }
}

async function onChange(e: Event): Promise<void> {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    const filter = el.dataset?.filter;
    if (filter === "discussion" || filter === "status" || filter === "folder") {
        fileFilters[filter] = el.value;
        renderSide();
        return;
    }
    if (el instanceof HTMLSelectElement && el.dataset?.agentRun !== undefined) {
        updateAgentRun("run", el.value);
        return;
    }
    if (state.dialog?.type === "configure" && el.dataset?.index !== undefined) {
        const index = Number(el.dataset.index);
        const mapping = state.dialog.instructionMappings[index];
        if (mapping) {
            if (el.name === "mapping-prefix") mapping.pathPrefix = el.value;
            else if (el.name === "mapping-root") mapping.instructionRoot = el.value;
            else if (el.name === "mapping-split" && el instanceof HTMLInputElement) mapping.splitLanguageSpecific = el.checked;
            return;
        }
    }
    if (el.closest?.("[data-lesson-form]")) {
        const candidate = el.closest<HTMLElement>("[data-lesson-form]");
        const form = candidate?.dataset?.lessonForm ? candidate : null;
        if (form) {
            form.dataset.destinationEdited = "true";
            void updateDestinationPreview(form);
        }
    }
    if (el instanceof HTMLInputElement && el.name === "review-skill-defaults" && state.dialog?.type === "agent-review") {
        state.dialog.saveSkillDefaults = el.checked;
        renderDialog();
        focusIn(`#dialog input[name="${el.name}"]`);
        return;
    }
    if (el instanceof HTMLInputElement && el.name === "review-skill" && state.dialog?.type === "agent-review") {
        const names = new Set(state.dialog.skillNames ?? []);
        if (el.checked) names.add(el.value);
        else names.delete(el.value);
        state.dialog.skillNames = (state.dialog.skillCatalog?.skills.map((skill) => skill.name) ?? [...names]).filter((name) => names.has(name));
        return;
    }
    if (el instanceof HTMLInputElement && (el.name === "review-save-defaults" || el.name === "review-skip-dialog") && state.dialog?.type === "agent-review") {
        state.dialog[el.name === "review-save-defaults" ? "saveDefaults" : "skipDialog"] = el.checked;
        renderDialog();
        focusIn(`#dialog input[name="${el.name}"]`);
        return;
    }
    if (el.name === "review-triage" && state.dialog?.type === "agent-review" && isTriageMode(el.value)) {
        state.dialog.triageMode = el.value;
        return;
    }
    if (el.name === "review-transport" && state.dialog?.type === "agent-review" && (el.value === "sessions" || el.value === "background")) {
        state.dialog.transport = el.value;
        renderDialog();
        focusIn('#dialog select[name="review-transport"]');
        return;
    }
    if (el instanceof HTMLInputElement && el.name === "review-keep-sessions" && state.dialog?.type === "agent-review") {
        state.dialog.keepSessions = el.checked;
        return;
    }
    if (el.name === "review-focus" && state.dialog?.type === "agent-review") {
    if (isReviewFocus(el.value)) state.dialog.focus = el.value;
        return;
    }
    if ((el.name === "autoSaveLearnedRules" || el.name === "delivery" || el.name === "commentConcurrency") && state.dialog?.type === "configure") {
        if (el instanceof HTMLInputElement && el.name === "autoSaveLearnedRules") state.dialog.autoSaveLearnedRules = el.checked;
        if (el.name === "delivery" && (el.value === "immediate" || el.value === "batch" || el.value === "ask")) state.dialog.delivery = el.value;
        if (el.name === "commentConcurrency" && /^[1-4]$/.test(el.value)) state.dialog.commentConcurrency = Number(el.value);
        return;
    }
    if (el.dataset?.action !== "status") return;
    const threadId = el.dataset.thread;
    if (!threadId || !isThreadStatus(el.value)) return;
    await setThreadStatus(threadId, el.value);
}

function updateReviewCommands(textarea: HTMLTextAreaElement): void {
    const menu = textarea.closest(".composer")?.querySelector<HTMLElement>(".review-commands");
    if (!menu) return;
    const commands = reviewCommandSuggestions(textarea.value);
    menu.hidden = !commands.length;
    menu.innerHTML = commands.map(({ name, description }, index) =>
        `<button type="button" tabindex="-1" data-action="review-command" data-command="${name}"${index ? "" : ' class="selected"'}><strong>/${name}</strong> <span>${esc(description)}</span></button>`
    ).join("");
}

function onInput(e: Event): void {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el.dataset?.filter === "query") {
        fileFilters.query = el.value;
        renderSide();
        return;
    }
    if (state.dialog?.type === "configure" && el.dataset?.index !== undefined) {
        const index = Number(el.dataset.index);
        const mapping = state.dialog.instructionMappings[index];
        if (mapping) {
            if (el.name === "mapping-prefix") mapping.pathPrefix = el.value;
            else if (el.name === "mapping-root") mapping.instructionRoot = el.value;
            return;
        }
    }
    const control = el.dataset?.imageControl;
    if (control === "split" || control === "opacity") {
        const path = el.dataset.path ?? "";
        const amount = Math.min(100, Math.max(0, Number(el.value) || 0));
        const view = { ...imageView(path) };
        view[control] = amount;
        state.imageViews.set(path, view);
        el.closest(".image-diff")?.querySelector<HTMLElement>(".image-compare")?.style.setProperty(`--${control}`, control === "split" ? `${amount}%` : String(amount));
        return;
    }
    const candidate = el.closest?.<HTMLElement>("[data-lesson-form]");
    const form = candidate?.dataset?.lessonForm ? candidate : null;
    if (form) {
        form.dataset.destinationEdited = "true";
        void updateDestinationPreview(form);
    }
    if ((el.name === "review-models" || el.name === "review-intent") && state.dialog?.type === "agent-review") {
        state.dialog[el.name === "review-models" ? "models" : "intent"] = el.value;
        return;
    }
    if (el.dataset?.composer) {
        setDraft(el.dataset.composer, el.value);
        el.closest(".composer")?.classList.add("open");
        if (el instanceof HTMLTextAreaElement) updateReviewCommands(el);
    }
}

async function onPaste(event: ClipboardEvent): Promise<void> {
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement) || !field.dataset.composer || field.disabled || !state.review) return;
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    const key = field.dataset.composer;
    const reviewId = state.review.reviewId;
    if (imageUploads.has(key)) return;
    if (getDraftImages(key).length + files.length > 4) {
        toast("A comment can attach up to four images.", true);
        return;
    }
    const upload = { key };
    imageUploads.set(key, upload);
    render();
    const active = () => state.review?.reviewId === reviewId && imageUploads.get(upload.key) === upload;
    try {
        for (const file of files) {
            if (!active()) return;
            if (file.size > 2 * 1024 * 1024) throw new Error("Paste an image up to 2 MB.");
            const response = await fetch("/api/comment-images", { method: "POST",
                headers: { "X-MR-Token": TOKEN, "X-MR-Review": reviewId }, body: file });
            const result: unknown = await response.json();
            if (!active()) return;
            if (!response.ok || !isRecord(result) || typeof result.imageId !== "string") {
                throw new Error(isRecord(result) && isRecord(result.error) && typeof result.error.message === "string"
                    ? result.error.message : "Could not attach the image.");
            }
            setDraftImages(upload.key, [...new Set([...getDraftImages(upload.key), result.imageId])]);
        }
    } catch (error) {
        if (active()) toast(errorMessage(error), true);
    } finally {
        if (active()) {
            imageUploads.delete(upload.key);
            render();
        }
    }
}

function onKeyDown(e: KeyboardEvent): void {
    if (fileMenu && e.isComposing) return;
    if (fileMenu && (e.key === "Escape" || (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.dataset.filter === "query"))) {
        e.preventDefault();
        closeFileMenu(true);
        return;
    }
    if (fileMenu === "comparison" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("#file-menu .file-option"));
        const index = buttons.findIndex(button => button === document.activeElement);
        if (index >= 0) {
            e.preventDefault();
            buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
            return;
        }
    }
    if (state.dialog) {
        if (e.key === "Escape") {
            e.preventDefault();
            closeConfigure();
        } else if (e.key === "Tab") trapTab(e);
        return;
    }
    const el = e.target;
    if (e.key === "Escape" && state.agentActivityOpen && !(el instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        closeAgentActivity(true);
        return;
    }
    if (!(el instanceof HTMLTextAreaElement)) return;
    const key = el.dataset.composer;
    if (!key) return;
    const menu = el.closest(".composer")?.querySelector<HTMLElement>(".review-commands:not([hidden])");
    if (menu && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const options = Array.from(menu.querySelectorAll<HTMLButtonElement>("button"));
        const selected = options.findIndex((option) => option.classList.contains("selected"));
        if (e.key === "Escape") {
            e.preventDefault();
            menu.hidden = true;
            return;
        }
        if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === "Tab")) {
            e.preventDefault();
            if (e.key === "Enter" || e.key === "Tab") options[Math.max(0, selected)].click();
            else {
                const next = (selected + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
                options.forEach((option, index) => option.classList.toggle("selected", index === next));
            }
            return;
        }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submit(key);
    } else if (e.key === "Escape") {
        e.preventDefault();
        const empty = !el.value.trim() && !getDraftImages(key).length && !imageUploads.has(key);
        if (key.startsWith("reply:") && empty) {
            el.closest(".composer")?.classList.remove("open");
            el.blur();
        } else if (empty) closeComposer(key, true);
        else el.blur();
    }
}

function onFocusIn(e: FocusEvent): void {
    const el = e.target;
    if (fileMenu && el instanceof Element && !el.closest('#file-menu, [data-action="file-menu"]')) closeFileMenu(false);
    if (el instanceof HTMLTextAreaElement && el.dataset.composer) {
        el.closest(".composer")?.classList.add("open");
        updateReviewCommands(el);
    }
}

function onFocusOut(e: FocusEvent): void {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement)) return;
    const key = el.dataset?.composer;
    const menu = el.closest(".composer")?.querySelector<HTMLElement>(".review-commands");
    if (menu) menu.hidden = true;
    if (!key || !key.startsWith("reply:")) return;
    setTimeout(() => {
        const box = el.closest(".composer");
        if (box && !el.value.trim() && !getDraftImages(key).length && !imageUploads.has(key) && !box.contains(document.activeElement)) box.classList.remove("open");
    }, 150);
}

// ---------- Overview ruler (change markers beside the scrollbar) ----------

// Merges adjacent rows of the same kind so a long change becomes one marker, not one per line.
type RulerItem = { kind: "thread" | "add" | "del"; top: number; height: number };
function rulerMarks(items: RulerItem[], scrollHeight: number, minPx = 3): Array<{ kind: RulerItem["kind"]; top: number; topPct: number; heightPct: number; minPx: number }> {
    const marks: Array<{ kind: RulerItem["kind"]; top: number; bottom: number }> = [];
    for (const it of items) {
        const last = marks[marks.length - 1];
        if (last && last.kind === it.kind && it.top <= last.bottom + 1) {
            last.bottom = Math.max(last.bottom, it.top + it.height);
            continue;
        }
        marks.push({ kind: it.kind, top: it.top, bottom: it.top + it.height });
    }
    return marks.map((m) => ({
        kind: m.kind,
        top: m.top,
        topPct: (m.top / scrollHeight) * 100,
        heightPct: (Math.max(m.bottom - m.top, 0) / scrollHeight) * 100,
        minPx,
    }));
}

function renderRuler(): void {
    const main = $("#main");
    const ruler = $("#ruler");
    if (!main || !ruler) return;
    const mainRect = main.getBoundingClientRect();
    ruler.style.right = `${main.offsetWidth - main.clientWidth}px`;
    const offset = main.scrollTop - mainRect.top;
    const items: RulerItem[] = [];
    for (const el of Array.from(main.querySelectorAll<HTMLTableRowElement>("tr.row.add, tr.row.del, tr.inline"))) {
        const r = el.getBoundingClientRect();
        if (!r.height) continue;
        const kind = el.classList.contains("inline") ? "thread" : el.classList.contains("add") ? "add" : "del";
        items.push({ kind, top: r.top + offset, height: r.height });
    }
    const scrollable = main.scrollHeight > main.clientHeight;
    ruler.hidden = !scrollable || items.length === 0;
    if (ruler.hidden) {
        ruler.innerHTML = "";
        return;
    }
    ruler.innerHTML = rulerMarks(items, main.scrollHeight)
        .map((m) => `<div class="mark ${m.kind}" data-top="${m.top}" style="top:${m.topPct}%;height:max(${m.minPx}px, ${m.heightPct}%)"></div>`)
        .join("")
        + `<div class="viewport"></div>`;
    paintRulerViewport();
}

function paintRulerViewport(): void {
    const main = $("#main");
    const vp = $("#ruler .viewport");
    if (!main || !vp) return;
    vp.style.top = `${(main.scrollTop / main.scrollHeight) * 100}%`;
    vp.style.height = `${(main.clientHeight / main.scrollHeight) * 100}%`;
}

function onRulerClick(e: MouseEvent): void {
    const main = $("#main");
    const ruler = $("#ruler");
    if (!main || !ruler || !(e.target instanceof Element)) return;
    const mark = e.target.closest<HTMLElement>(".mark");
    const target = mark
        ? Number(mark.dataset.top)
        : ((e.clientY - ruler.getBoundingClientRect().top) / ruler.clientHeight) * main.scrollHeight;
    main.scrollTo({ top: Math.max(0, target - main.clientHeight / 3), behavior: "smooth" });
}

// ---------- Line selection (click / shift-click / drag on line numbers or "+") ----------

function rowFromEvent(e: MouseEvent): RowPosition | null {
    if (!(e.target instanceof Element)) return null;
    const tr = e.target.closest<HTMLTableRowElement>("tr.row");
    const path = tr?.closest<HTMLElement>("[data-file]")?.dataset.file;
    if (!tr || !path) return null;
    return { path, h: Number(tr.dataset.h), i: Number(tr.dataset.i), full: Boolean(tr.closest(".diff")?.classList.contains("full")) };
}

function paintSelection(): void {
    const sel = state.selection;
    for (const tr of Array.from(document.querySelectorAll<HTMLTableRowElement>("tr.row"))) {
        const on = sel && tr.closest<HTMLElement>("[data-file]")?.dataset.file === sel.path && Number(tr.dataset.h) === sel.hunk && Number(tr.dataset.i) >= sel.from && Number(tr.dataset.i) <= sel.to;
        tr.classList.toggle("sel", Boolean(on));
    }
}

function onMouseDown(e: MouseEvent): void {
    if (e.target instanceof Element && e.target.closest(".review-commands button")) {
        e.preventDefault(); // Keep the composer focused until the click chooses a command.
        return;
    }
    if (e.button !== 0 || !(e.target instanceof Element) || !e.target.closest("td.ln, td.gut")) return;
    const pos = rowFromEvent(e);
    if (!pos) return;
    e.preventDefault();
    const { path } = pos;
    const sel = state.selection;
    if (e.shiftKey && sel && sel.path === path && sel.hunk === pos.h && sel.full === pos.full) {
        sel.from = Math.min(sel.anchor, pos.i);
        sel.to = Math.max(sel.anchor, pos.i);
    } else {
        state.selection = { path, hunk: pos.h, anchor: pos.i, from: pos.i, to: pos.i, full: pos.full };
    }
    state.dragging = true;
    paintSelection();
}

function onMouseOver(e: MouseEvent): void {
    if (!state.dragging) return;
    const pos = rowFromEvent(e);
    const sel = state.selection;
    if (!pos || !sel || pos.path !== sel.path || pos.h !== sel.hunk) return;
    sel.from = Math.min(sel.anchor, pos.i);
    sel.to = Math.max(sel.anchor, pos.i);
    paintSelection();
}

function onMouseUp(): void {
    if (!state.dragging) return;
    state.dragging = false;
    const selection = state.selection;
    if (!selection) return;
    const file = displayFile(selection.path);
    if (!file) return;
    const key = lineComposerKey(file.path, selectionRange(file, selection));
    // Gutter mousedown kept the previous editor focused. This render transfers focus.
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && active.dataset.composer?.startsWith("line:") && active.dataset.composer !== key) {
        active.blur();
    }
    render();
    focusComposer(key);
}

// ---------- Boot ----------

document.addEventListener("click", onClick);
document.addEventListener("auxclick", (e) => {
    if (e.button === 1) void onClick(e);
});
document.addEventListener("change", onChange);
document.addEventListener("input", onInput);
document.addEventListener("paste", onPaste);
document.addEventListener("keydown", onKeyDown);
document.addEventListener("focusin", onFocusIn);
document.addEventListener("focusout", onFocusOut);
document.addEventListener("mousedown", onMouseDown);
document.addEventListener("mouseover", onMouseOver);
document.addEventListener("mouseup", onMouseUp);
document.addEventListener("click", (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest("#ruler")) onRulerClick(e);
    else requestAnimationFrame(renderRuler);
});
document.addEventListener("scroll", (e: Event) => {
    if (!(e.target instanceof HTMLElement)) return;
    if (e.target.id === "main") paintRulerViewport();
    if (e.target.id === "side") positionFileMenu();
}, true);
globalThis.addEventListener?.("resize", () => {
    if (fileMenu) renderSide(true);
    positionAgentActivity();
    requestAnimationFrame(renderRuler);
});

setInterval(() => {
    if (!state.review || state.dragging) return;
    if (document.activeElement?.tagName === "TEXTAREA") renderTop();
    else render({ background: true });
}, 30000);

// Pull request state changes on GitHub without any local event, so poll it while the canvas is on screen.
setInterval(() => {
    if (state.review) checkPullRequest();
}, PULL_REQUEST_POLL_MS);
document.addEventListener("visibilitychange", () => {
    if (state.review && Date.now() - lastPullRequestCheck >= PULL_REQUEST_POLL_MS) checkPullRequest();
});

if (!TOKEN) {
    requiredElement("#top").innerHTML = `<span class="del">Missing access token. Reopen the canvas.</span>`;
} else {
    loadState()
        .catch((err: unknown) => {
            requiredElement("#top").innerHTML = `<span class="del">${esc(errorMessage(err))}</span>`;
        })
        .finally(connect);
}
