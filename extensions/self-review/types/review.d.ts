// Domain model: the stored shape of a review (review.json), which the provider also serves unchanged to the browser
// as `review` from /api/state. Shared by the Node provider and browser. No Node or SDK imports here.
// See docs/architecture.md.
import type {
    AgentReviewOptions,
    DeliveredSeparation,
    DeliveryChoice,
    FindingTriage,
    ReviewCompletion,
    ReviewScope,
} from "./contracts.js";

export type DiffSide = "old" | "new";
export type ThreadKind = "overview" | "file" | "change" | "line";
export type ThreadStatus = "active" | "resolved" | "wontfix" | "closed";

export interface ReviewDescription {
    body: string;
    version: number;
    revisionId: string | null;
    updatedAt: string;
}

export interface MessageDelivery {
    state: "draft" | "saving" | "failed" | "queued" | "processing" | "no-reply" | "replied";
    attempts?: number;
    attemptId?: string;
    claimPid?: number;
    senderSessionId?: string;
    processedBy?: string;
    sessionMessageId?: string | null;
    batchId?: string;
    parallel?: boolean;
    parallelPhase?: "analyzing" | "ready" | "applying";
    submittedBatchId?: string;
    error?: string | null;
    updatedAt?: string;
    queuedAt?: string;
    processingAt?: string;
    repliedAt?: string;
}

export interface ReviewMessage {
    imageIds?: string[];
    messageId: string;
    author: "user" | "agent";
    body: string;
    createdAt: string;
    clientRequestId?: string | null;
    delivery?: MessageDelivery;
    outcome?: string | null;
    verification?: string | null;
    inReplyTo?: string | null;
    lessonIds?: string[];
    descriptionContext?: ReviewDescription | null;
    reviewIntent?: "approve" | "auto-approve";
}

export interface ReviewAnchor {
    revisionId: string;
    path: string;
    oldPath?: string | null;
    side?: DiffSide;
    startLine?: number;
    endLine?: number;
    selectedLines?: string[];
    hunkHeader?: string | null;
    hunkText?: string | null;
}

export interface ReviewLocation extends ReviewAnchor {
    state: "current" | "outdated";
}

export interface FindingEvidence { source: string; baseline: string; validation: string }
export type Criticality = "critical" | "high" | "medium" | "low";

export interface FindingContribution {
    model: string;
    body: string;
    evidence: FindingEvidence;
    kind?: string;
    category?: string;
    assessment?: string;
    severity?: string;
    anchor?: ReviewAnchor | null;
    lineEstimate?: LineEstimate;
}

export interface ConsensusVote {
    model: string;
    decision: "agree" | "disagree" | "uncertain";
    // The reviewer's final severity for a finding group; absent for Ponytail groups and runs that predate severity votes.
    severity?: string;
    // Consequence if the finding is real, not merge priority. Null means insufficient evidence.
    criticality?: Criticality | null;
    discussion: string;
    rationale: string;
}

// An agentic review finding published as a thread.
export interface FindingMetadata {
    runId: string;
    model: string;
    category: string;
    revisionId: string;
    assessment: string;
    severity: string;
    criticality?: Criticality;
    evidence: FindingEvidence;
    // Simplifications only. A published group carries its most conservative contribution's estimate,
    // and none when any contribution lacks one.
    lineEstimate?: LineEstimate;
    usefulness?: "useful" | "not-useful";
    triage?: FindingTriage;
    approvalMessageId?: string;
    // Outcomes at or before this message belong to the previous, reopened request.
    reopenedAfterMessageId?: string;
    // Whether every contributing file's complete diff is unchanged against the same baseline.
    // This is a snapshot comparison, not a validation of the finding or its dependencies.
    fileCheck?: { revisionId: string; unchanged: boolean };
    contributions?: FindingContribution[];
    votes?: ConsensusVote[];
}

export interface ReviewThread {
    threadId: string;
    kind: ThreadKind;
    status: ThreadStatus;
    author: "user" | "agent";
    createdAt: string;
    anchor: ReviewAnchor | null;
    location: ReviewLocation | null;
    messages: ReviewMessage[];
    agentReview?: FindingMetadata;
    ponytailReport?: { runId: string; revisionId: string };
    // The archived thread this follow-up was started from.
    followUpOf?: string;
}

export interface RuleDestination {
    kind: "general" | "language";
    language?: string;
    applyTo?: string;
    pathPrefix?: string;
    instructionRoot?: string;
}

export interface Lesson {
    lessonId: string;
    reviewId: string;
    threadId: string;
    messageId: string;
    sourceMessageId?: string;
    scope: string;
    rule: string;
    reviewedPath?: string;
    destination?: RuleDestination;
    status?: string;
    savedTo: string | null;
    inferredMapping?: { pathPrefix: string; instructionRoot: string };
    createdAt: string;
    updatedAt?: string;
    saveError?: string;
}

export interface ReviewRevision {
    revisionId: string;
    fingerprint: string;
    createdAt: string;
    headCommit: string;
    baseCommit: string;
    files: number;
    additions: number;
    deletions: number;
}

export interface GitUpstream { name: string; ahead: number | null; behind: number | null }

// A bundled review skill pinned to the release a run used.
export interface RunSkill {
    name: string;
    role: "review" | "ponytail";
    bundled: true;
    release: string;
    releaseCommit: string;
    fileCommit: string;
    sha256: string;
}

export interface PonytailBenefit {
    proposal: string;
    benefit: string;
    evidence: FindingEvidence;
    lineEstimate?: LineEstimate;
}

// How much smaller the reviewed change would be: the added lines a simplification replaces, and its new lines.
export interface LineEstimate {
    ranges: { path: string; startLine: number; endLine: number }[];
    replacementLines: number;
}

export interface PonytailResult {
    status: string;
    summary: string;
    benefits: PonytailBenefit[];
}

export interface ConsensusGroup {
    kind: "finding" | "ponytail";
    sources: { model: string; index: number }[];
    votes: ConsensusVote[];
    // The consensus session's fix/skip/ask decision for an agreed finding group (sub-session runs).
    triage?: FindingTriage;
}

export interface ReviewerUsage {
    totalNanoAiu?: number;
    status: "complete" | "partial" | "unavailable";
}

export type ReviewSessionRole = "root" | "reviewer" | "consensus";

export interface SessionUsage extends ReviewerUsage {
    role: ReviewSessionRole;
    model?: string;
    // Working milliseconds per message the sub-session handled, from its log. A reviewer's first message is its
    // review; later ones are discussion and voting. Absent when the log could not be read.
    requestMs?: number[];
}

export interface ReviewSessions {
    root?: string;
    reviewers: Record<string, string>;
    consensus?: string;
}

export interface ReviewLaunch { startedAt: string; pending?: boolean }

export interface AgentReviewResult {
    model: string;
    digest: string;
    state: "failed" | "completed";
    error?: string;
    summary?: string;
    ponytail?: PonytailResult;
    threadIds: string[];
    candidates?: ReviewThread[];
    finishedAt: string;
}

export interface AgentReviewRun extends AgentReviewOptions {
    runId: string;
    skills?: RunSkill[];
    revisionId: string;
    owner: string;
    state: "sending" | "queued" | "running" | "stopping" | "stopped" | "failed" | "partial" | "completed" | "closed";
    createdAt: string;
    results: AgentReviewResult[];
    claimPid: number;
    // Present only for provider-dispatched runs. Names map to acknowledged host task IDs.
    workers?: Record<string, string>;
    reviewerUsage?: Record<string, ReviewerUsage>;
    finishedAt?: string;
    transportState?: "sending" | "queued" | "consumed" | "failed" | "withdrawn";
    stopRequestedAt?: string;
    stopAcknowledgedAt?: string;
    error?: string;
    transportId?: string;
    ponytailThreadId?: string;
    protocol?: "consensus-v1";
    // An in-flight run started before criticality voting can still finalize its original ballots.
    requiresCriticalityVote?: true;
    // Ponytail opportunities are ordinary simplification findings, and simplification findings carry line estimates.
    // Earlier runs reported Ponytail benefits separately (results[].ponytail, ponytail groups and a report thread).
    unifiedSimplification?: true;
    // Finalization idempotency key; retained with error while a failed sub-session run drains.
    consensusDigest?: string;
    consensus?: ConsensusGroup[];
    discussion?: { model: string; response: string }[];
    triage?: { state: "requested" | "discussing" | "completed" | "failed"; childSessionId?: string; error?: string };
    instanceId?: string;
    // Sub-session runs: the hash of the root's one-time join grant, the sessions that joined, and their AI-credit usage by session ID.
    grantHash?: string;
    sessions?: ReviewSessions;
    sessionUsage?: Record<string, SessionUsage>;
    // Sub-session runs: when the root began each launch, keyed by launchKey(). A pending launch may have created
    // a session that is not recorded yet, so Stop cannot be confirmed until it is recorded or reported as not created.
    launches?: Record<string, ReviewLaunch>;
    // Consensus follow-ups admitted before Stop must finish dispatching before shutdown is confirmed.
    pendingMessages?: Record<string, { sessionId: string; startedAt: string; error?: string }>;
}

export interface ReviewGit {
    branch: string;
    headCommit: string;
    baseCommit: string;
    // Exceptions to matching a reviewed path to the same name at HEAD. Null means a local addition.
    headPaths?: [path: string, headPath: string | null][];
    upstream: GitUpstream | null;
    uncommittedFiles: number;
    capturedAt: string;
    delivered?: { pullRequestNumber: number; separation: DeliveredSeparation };
}

export interface Review {
    schema: number;
    reviewId: string;
    repoRoot: string;
    branch: string | null;
    originBranch?: string | null;
    title: string;
    base: string | null;
    paths: string[];
    exclude: string[];
    includeUntracked: boolean;
    contextLines: number;
    scope?: ReviewScope | "commit";
    currentRevisionId: string | null;
    revisions: ReviewRevision[];
    threads: ReviewThread[];
    lessons: Lesson[];
    git: ReviewGit | null;
    deliveryMode?: DeliveryChoice;
    agentReviews?: AgentReviewRun[];
    description?: ReviewDescription;
    siblingReviewId?: string;
    // Merged pull requests observed for this review, oldest first.
    completions?: ReviewCompletion[];
    createdAt: string;
    updatedAt?: string;
    headCommit?: string;
    baseCommit?: string;
}
