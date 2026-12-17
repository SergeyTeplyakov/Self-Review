import type {
    DiffSide, FindingMetadata, Lesson, ReviewAnchor, ReviewMessage, ReviewThread, ThreadKind, ThreadStatus,
} from "../../types/review.js";

// Row indices change between the compact and full diff. The side and final line
// identify the same draft in both views, including ranges ending on the same row.
export function lineDraftRows(
    path: string, selectedKey: string,
    contexts: ReadonlyMap<string, { kind?: ThreadKind; path?: string; side?: DiffSide; endLine?: number; line?: { line: string; o: string } }>,
    hasDraft: (key: string) => boolean,
) {
    const rows = new Map<string, string[]>();
    for (const [key, context] of contexts) {
        if (key === selectedKey || context.kind !== "line" || context.path !== path || !context.side || !context.endLine || !hasDraft(key)) continue;
        // A mixed selection can end on a deletion beyond its submitted new-side range.
        const row = context.line?.line.startsWith("del ") ? `old:${context.line.o}` : `${context.side}:${context.endLine}`;
        rows.set(row, [...rows.get(row) ?? [], key]);
    }
    return rows;
}

export interface DiscussionCounts {
    total: number;
    toAddress: number;
}

export interface ThreadApproval {
    state: string;
    reason: string;
}

export interface ReplyComposerState {
    focused?: boolean;
    draft: string;
    imageIds: readonly string[];
    open: boolean;
    batching: boolean;
    pending: boolean;
    sending: boolean;
    uploading: boolean;
    error?: string | null;
    revisionId?: string | null;
}

export interface ThreadViewContext {
    placedThreadIds: readonly string[];
    showLocationThreadIds: readonly string[];
    currentRevisionId?: string | null;
    collapsedThreadIds: readonly string[];
    expandedThreadIds: readonly string[];
    pendingStatuses: Readonly<Record<string, ThreadStatus>>;
    pendingUsefulnessThreadIds: readonly string[];
    approvingThreadIds: readonly string[];
    approvals: Readonly<Record<string, ThreadApproval>>;
    busy: boolean | null;
    now: number;
    replyComposers: Readonly<Record<string, ReplyComposerState>>;
    lessons: readonly Lesson[];
}

export interface DeliveryActionView {
    action: "send-draft" | "discard-draft" | "retry";
    label: string;
}

export interface DeliveryNoticeView {
    messageId: string;
    className: string;
    title?: string;
    text: string;
    actions: readonly DeliveryActionView[];
}

export interface MessageLessonView {
    lesson: Lesson;
    status: "proposed" | "saved" | "declined";
    statusTitle: string;
    canSave: boolean;
}

export interface MessageView {
    message: ReviewMessage;
    avatar: string;
    speaker: string;
    automatic: boolean;
    avatarAgent: boolean;
    outcome: string | null;
    verification: string | null;
    delivery: DeliveryNoticeView | null;
    savedLesson: boolean;
    lessons: readonly MessageLessonView[];
    findingEvidence: FindingEvidenceView | null;
}

export interface EvidenceSectionView {
    label: string;
    text: string | null;
}

export interface FindingContributionView {
    model: string;
    assessment: string | null;
    severity: string | null;
    anchor: string | null;
    body: string;
    evidence: readonly EvidenceSectionView[];
}

export interface FindingEvidenceView {
    sections: readonly EvidenceSectionView[];
    contributions: readonly FindingContributionView[];
    votes: readonly { model: string; decision: string; severity: string | null; discussion: string; rationale: string }[];
}

export interface StatusActionView {
    label: string;
    target: ThreadStatus;
    title: string;
    pending: boolean;
}

export interface FindingActionsView {
    approval: {
        label: string;
        title: string;
        state: string;
        enabled: boolean;
        pending: boolean;
        revalidate: boolean;
        note: string | null;
    };
    discuss: { label: string; enabled: boolean };
    usefulness: readonly {
        label: string;
        value: "useful" | "not-useful";
        pressed: boolean;
        pending: boolean;
    }[];
    status: StatusActionView;
}

export interface ThreadView {
    threadId: string;
    kind: ThreadKind;
    kindLabel: string;
    location: string;
    showLocation: boolean;
    movedLocation: { text: string; title: string } | null;
    anchorChange: { label: string; note: string } | null;
    applicability: { label: string; title: string } | null;
    status: {
        value: ThreadStatus;
        label: string;
        pending: boolean;
        options: readonly { value: ThreadStatus; label: string }[];
    };
    statusBadge: { label: string; className: string } | null;
    findingBadges: readonly { text: string; title?: string }[];
    defaultCollapsed: boolean;
    collapsed: boolean;
    hasDraftReply: boolean;
    pendingDeliveries: readonly DeliveryNoticeView[];
    originalCode: { revisionId: string; lines: string; selectedLines: readonly string[] } | null;
    messages: readonly MessageView[];
    findingEvidence: FindingEvidenceView | null;
    triage: { label: string; reason: string } | null;
    findingActions: FindingActionsView | null;
    statusAction: StatusActionView | null;
    composer: ReplyComposerState & { key: string; placeholder: string };
}

const LESSON_STATUS_TITLES = {
    proposed: "Proposed by Copilot and not saved yet.",
    saved: "Saved as a guideline for future work.",
    declined: "Declined; not saved.",
} as const;

const THREAD_STATUSES: readonly ThreadStatus[] = ["active", "resolved", "wontfix", "closed"];
const STATUS_LABELS: Record<ThreadStatus, string> = { active: "active", resolved: "resolved", wontfix: "won't fix", closed: "closed" };
const ASSESSMENT_LABELS: Readonly<Record<string, string>> = {
    confirmed: "Confirmed", "pre-existing": "Pre-existing", rejected: "Rejected", unverified: "Unverified",
};
const SEVERITY_LABELS: Readonly<Record<string, string>> = {
    critical: "Critical", required: "Required", optional: "Optional", nit: "Nit", fyi: "FYI",
};
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
    bug: "bug", suggestion: "suggestion", simplification: "simplification", issue: "issue",
};
const EVIDENCE_LABELS = [
    ["source", "Source / requirement"],
    ["baseline", "Baseline comparison"],
    ["validation", "Validation / limits"],
] as const;

export function lessonStatus(lesson: Lesson): keyof typeof LESSON_STATUS_TITLES {
    return lesson.status === "proposed" || lesson.status === "declined" || lesson.status === "saved" ? lesson.status : "saved";
}

export function lessonStatusTitle(status: keyof typeof LESSON_STATUS_TITLES): string {
    return LESSON_STATUS_TITLES[status];
}

export function lineLabel(loc: Partial<ReviewAnchor> | null | undefined): string {
    if (!loc || loc.startLine == null) return "";
    return loc.startLine === loc.endLine ? `L${loc.startLine}` : `L${loc.startLine}–${loc.endLine}`;
}

export function locationLabel(thread: ReviewThread): string {
    const loc: Partial<ReviewAnchor> = thread.location ?? thread.anchor ?? {};
    if (thread.kind === "overview") return "Overall";
    if (thread.kind === "file") return loc.path ?? "";
    return `${loc.path ?? ""} ${lineLabel(loc)}${loc.side === "old" ? " (old)" : ""}`;
}

export function categoryLabel(category: string): string {
    return CATEGORY_LABELS[category] ?? category;
}

export function discussionCountView({ total, toAddress }: DiscussionCounts) {
    return {
        label: `${toAddress}/${total} discussion${total === 1 ? "" : "s"}`,
        title: `${toAddress} active / ${total} total discussions. Active means work still requiring action. Each thread counts once, not once per reply or reviewer.`,
    };
}

export function navigationCounts(counts: DiscussionCounts | undefined, fileCount: number | undefined) {
    return fileCount === 0 && !counts?.toAddress ? undefined : counts;
}

export function sumDiscussionCounts(counts: Iterable<DiscussionCounts | undefined>): DiscussionCounts {
    const result = { total: 0, toAddress: 0 };
    for (const count of counts) {
        result.total += count?.total ?? 0;
        result.toAddress += count?.toAddress ?? 0;
    }
    return result;
}

function manualThreadNeedsWork(thread: ReviewThread): boolean {
    if (thread.status !== "active" || thread.ponytailReport) return false;
    if (thread.messages.some(m => m.author === "user" && m.delivery && m.delivery.state !== "replied")) return true;
    if (thread.location?.state === "outdated") return false;
    const last = thread.messages.at(-1);
    return last?.author === "user" && last.delivery?.state !== "replied"
        || last?.outcome === "needs-input" || last?.outcome === "blocked";
}

export function sidebarCounts(threads: ReviewThread[], outstanding: ReadonlySet<string>, reports: ReadonlySet<string>, isPlaced: (thread: ReviewThread) => boolean) {
    const files = new Map<string, DiscussionCounts>();
    const overview = { total: 0, toAddress: 0 };
    for (const thread of threads) {
        if (reports.has(thread.threadId) || thread.ponytailReport) continue;
        const toAddress = Number(thread.agentReview ? outstanding.has(thread.threadId) : manualThreadNeedsWork(thread));
        if (thread.kind === "overview" || !isPlaced(thread)) {
            overview.total++;
            overview.toAddress += toAddress;
        }
        const path = thread.location?.path ?? thread.anchor?.path;
        if (thread.kind !== "overview" && path) {
            const count = files.get(path) ?? { total: 0, toAddress: 0 };
            count.total++;
            count.toAddress += toAddress;
            files.set(path, count);
        }
    }
    return { overview, files };
}

function deliveryView(message: ReviewMessage, context: ThreadViewContext): DeliveryNoticeView | null {
    const delivery = message.delivery;
    if (!delivery) return null;
    const retry = (label: string): DeliveryActionView => ({ action: "retry", label });
    switch (delivery.state) {
        case "draft":
            return {
                messageId: message.messageId,
                className: "draft",
                title: "Held until you submit the review",
                text: "Draft",
                actions: [
                    { action: "send-draft", label: "Send now" },
                    { action: "discard-draft", label: "Discard" },
                ],
            };
        case "saving":
            return { messageId: message.messageId, className: "saving", text: "Sending to Copilot…", actions: [] };
        case "queued": {
            const stale = context.busy === false && delivery.queuedAt
                && context.now - Date.parse(delivery.queuedAt) > 120000;
            return {
                messageId: message.messageId,
                className: "queued",
                text: "Queued for Copilot",
                actions: stale ? [retry("Resend")] : [],
            };
        }
        case "processing":
            return {
                messageId: message.messageId,
                className: "processing",
                text: delivery.parallel
                    ? delivery.parallelPhase === "ready" ? "Waiting to apply"
                        : delivery.parallelPhase === "applying" ? "Applying change…"
                        : "Analyzing comment…"
                    : "Copilot is working…",
                actions: [],
            };
        case "replied":
            return { messageId: message.messageId, className: "replied", text: "✓ Replied", actions: [] };
        case "no-reply":
            return {
                messageId: message.messageId,
                className: "no-reply",
                title: delivery.error ?? "Copilot finished without replying in this thread",
                text: delivery.error ? "Processing failed" : "No reply",
                actions: [retry("Resend")],
            };
        case "failed":
            return {
                messageId: message.messageId,
                className: "failed",
                title: delivery.error ?? "",
                text: "Delivery failed",
                actions: [retry("Retry")],
            };
    }
}

function messageLessonView(message: ReviewMessage, lessons: readonly Lesson[]): MessageLessonView[] {
    return (message.lessonIds ?? []).flatMap((id) => {
        const lesson = lessons.find((item) => item.lessonId === id);
        if (!lesson) return [];
        const status = lessonStatus(lesson);
        return [{
            lesson,
            status,
            statusTitle: lessonStatusTitle(status),
            canSave: (status === "proposed" && (lesson.scope === "repo" || lesson.scope === "personal"))
                || (status === "saved" && lesson.scope === "repo" && Boolean(lesson.savedTo && lesson.inferredMapping)
                    && lesson.messageId === message.messageId),
        }];
    });
}

function messageView(message: ReviewMessage, context: ThreadViewContext): MessageView {
    const automatic = message.reviewIntent === "auto-approve";
    const lessons = messageLessonView(message, context.lessons);
    return {
        message,
        avatar: message.author === "agent" || automatic ? "AI" : "Me",
        speaker: automatic ? "Automatic fix policy" : message.author === "agent" ? "Copilot" : "You",
        automatic,
        avatarAgent: message.author === "agent" || automatic,
        outcome: message.author === "agent" && message.outcome ? message.outcome : null,
        verification: message.verification ?? null,
        delivery: deliveryView(message, context),
        savedLesson: message.author !== "agent" && context.lessons.some((lesson) =>
            lesson.sourceMessageId === message.messageId && lesson.status === "saved" && lesson.savedTo),
        lessons,
        findingEvidence: null,
    };
}

function evidenceSections(evidence: FindingMetadata["evidence"] | undefined): EvidenceSectionView[] {
    return EVIDENCE_LABELS.map(([key, label]) => ({
        label,
        text: typeof evidence?.[key] === "string" ? evidence[key] : null,
    }));
}

function findingEvidenceView(finding: FindingMetadata | undefined): FindingEvidenceView | null {
    if (!finding) return null;
    return {
        sections: evidenceSections(finding.evidence),
        contributions: (finding.contributions ?? []).map((contribution) => ({
            model: contribution.model,
            assessment: contribution.assessment ?? null,
            severity: contribution.severity ?? null,
            anchor: contribution.anchor
                ? `${contribution.anchor.path}${contribution.anchor.startLine != null ? ` · ${contribution.anchor.side ?? "new"} ${lineLabel(contribution.anchor)}` : ""}`
                : null,
            body: contribution.body,
            evidence: evidenceSections(contribution.evidence),
        })),
        votes: (finding.votes ?? []).map((vote) => ({
            model: vote.model,
            decision: vote.decision,
            severity: vote.severity ?? null,
            discussion: vote.discussion,
            rationale: vote.rationale,
        })),
    };
}

function statusAction(thread: ReviewThread, context: ThreadViewContext): StatusActionView {
    const pending = context.pendingStatuses[thread.threadId];
    const resolve = thread.status === "active";
    const target: ThreadStatus = resolve ? "resolved" : "active";
    return {
        label: pending ? (pending === "active" ? "Reactivating…" : "Resolving…") : resolve ? "Resolve" : "Reactivate",
        target,
        title: resolve ? "Mark this thread resolved" : "Reopen this thread as active",
        pending: Boolean(pending),
    };
}

function findingActions(thread: ReviewThread, context: ThreadViewContext): FindingActionsView | null {
    const finding = thread.agentReview;
    if (!finding) return null;
    const approval = context.approvals[thread.threadId] ?? { state: "blocked", reason: "This is not an agent finding." };
    const pending = context.pendingUsefulnessThreadIds.includes(thread.threadId);
    const approvalPending = context.approvingThreadIds.includes(thread.threadId);
    return {
        approval: {
            label: approval.state === "addressed" ? "Addressed" : approval.state === "approved" ? "Approved"
                : approval.state === "revalidate" ? "Recheck & apply" : "Approve",
            title: approval.reason,
            state: approval.state,
            enabled: (approval.state === "ready" || approval.state === "revalidate") && !approvalPending,
            pending: approvalPending,
            revalidate: approval.state === "revalidate",
            note: approval.state === "outdated" || approval.state === "blocked" || approval.state === "revalidate"
                ? approval.reason : null,
        },
        discuss: { label: "Discuss", enabled: true },
        usefulness: [
            { label: "Useful", value: "useful", pressed: finding.usefulness === "useful", pending },
            { label: "Not useful", value: "not-useful", pressed: finding.usefulness === "not-useful", pending },
        ],
        status: statusAction(thread, context),
    };
}

function triageView(finding: FindingMetadata | undefined): { label: string; reason: string } | null {
    const triage = finding?.triage;
    if (!triage) return null;
    return {
        label: triage.decision === "ask" ? "Needs your input" : triage.decision === "fix" ? "Recommend fixing" : "Skip",
        reason: triage.reason,
    };
}

export function threadView(thread: ReviewThread, context: ThreadViewContext): ThreadView {
    const id = thread.threadId;
    const loc: Partial<ReviewAnchor> & { state?: "current" | "outdated" } = thread.location ?? {};
    const anchor = thread.anchor;
    const anchorChanged = loc.state === "outdated";
    const anchorChange = anchorChanged ? {
        label: thread.agentReview ? "Original code changed" : "Outdated",
        note: thread.agentReview
            ? "The commented code changed or was removed; this does not establish whether the finding still applies"
            : "The commented code changed or was removed",
    } : null;
    const reply = context.replyComposers[id] ?? {
        draft: "", imageIds: [], open: false, batching: false, pending: false, sending: false, uploading: false,
    };
    const hasDraftReply = Boolean(reply.draft || reply.imageIds.length);
    const defaultCollapsed = (thread.status !== "active" || (anchorChanged && !thread.agentReview)) && !hasDraftReply;
    const collapsed = context.collapsedThreadIds.includes(id) || (defaultCollapsed && !context.expandedThreadIds.includes(id));
    const pendingDeliveries = thread.messages
        .filter((message) => message.delivery && message.delivery.state !== "replied")
        .map((message) => deliveryView(message, context))
        .filter((view): view is DeliveryNoticeView => view !== null);
    const finding = thread.agentReview;
    const moved = anchor?.startLine != null && loc.startLine != null
        && (anchor.startLine !== loc.startLine || anchor.endLine !== loc.endLine);
    const findingBadges = finding ? [
        {
            text: `${finding.contributions?.map((item) => item.model).join(", ") || finding.model} / ${categoryLabel(finding.category)}`,
            title: "Reported reviewer models",
        },
        {
            text: ASSESSMENT_LABELS[finding.assessment] ?? "Unverified",
            title: "Assessment reported by the coordinating agent",
        },
        { text: SEVERITY_LABELS[finding.severity] ?? "Severity not reported" },
    ] : [];
    const statusPending = Boolean(context.pendingStatuses[id]);
    const statusBadge = thread.status === "active" ? null : {
        label: STATUS_LABELS[thread.status],
        className: `st-${thread.status}`,
    };
    const findingEvidence = findingEvidenceView(finding);
    return {
        threadId: id,
        kind: thread.kind,
        kindLabel: thread.kind === "change" ? "change" : thread.kind,
        location: locationLabel(thread),
        showLocation: context.showLocationThreadIds.includes(id),
        movedLocation: moved && anchor ? {
            text: `(originally ${lineLabel(anchor)} in ${anchor.revisionId})`,
            title: `Line numbers changed since ${anchor.revisionId}`,
        } : null,
        anchorChange,
        applicability: !anchorChanged && !context.placedThreadIds.includes(id)
            ? { label: "Not in diff", title: "This location is not part of the current diff" }
            : null,
        status: {
            value: thread.status,
            label: STATUS_LABELS[thread.status],
            pending: statusPending,
            options: THREAD_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
        },
        statusBadge,
        findingBadges,
        defaultCollapsed,
        collapsed,
        hasDraftReply,
        pendingDeliveries,
        originalCode: anchorChanged && anchor?.selectedLines?.length ? {
            revisionId: anchor.revisionId,
            lines: lineLabel(anchor),
            selectedLines: anchor.selectedLines,
        } : null,
        messages: thread.messages.map((message, index) => ({
            ...messageView(message, context),
            findingEvidence: index === 0 ? findingEvidence : null,
        })),
        findingEvidence,
        triage: triageView(finding),
        findingActions: findingActions(thread, context),
        statusAction: finding ? null : statusAction(thread, context),
        composer: {
            ...reply,
            key: `reply:${id}`,
            placeholder: "Reply…",
            open: reply.open || hasDraftReply || reply.pending || reply.imageIds.length > 0 || reply.uploading,
            revisionId: context.currentRevisionId,
        },
    };
}
