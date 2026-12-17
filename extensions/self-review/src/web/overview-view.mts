import type { Review } from "../../types/review.js";
import type { ThreadViewContext } from "./thread-view.mjs";

interface OverviewState {
    fileCount: number | undefined;
    reportThreadIds?: ReadonlySet<string>;
    linkedThreadId?: string;
    hasOverviewDraft: boolean;
    context: ThreadViewContext;
}

export function overviewViewModel(review: Review, state: OverviewState) {
    const { fileCount, reportThreadIds, linkedThreadId, hasOverviewDraft, context } = state;
    const empty = fileCount === 0;
    const draft = review.description;
    const stale = draft && draft.revisionId !== review.currentRevisionId;
    const revision = draft?.revisionId;
    // Older runs' simplification reports belong to their run under Agent reviews.
    const threads = review.threads.filter(t => !reportThreadIds?.has(t.threadId));
    const overall = threads.filter(t => t.kind === "overview" && t.status === "active");
    const active = threads.filter(t => t.kind !== "overview" && t.status === "active");
    const placed = new Set(context.placedThreadIds);
    const done = threads.filter(t => {
        if (t.status === "active") return false;
        if (!empty || (t.threadId === linkedThreadId && context.expandedThreadIds.includes(t.threadId))) return true;
        const reply = context.replyComposers[t.threadId];
        return Boolean(reply?.draft || reply?.imageIds.length || reply?.pending || reply?.uploading)
            || t.messages.some(m => m.delivery && m.delivery.state !== "replied");
    });
    return {
        empty,
        description: empty && (!draft || stale) ? null : {
            heading: empty ? "Saved overview" : "Change overview",
            metadata: "Local PR-style draft; not synced to the published PR."
                + (draft ? ` v${draft.version}` : "")
                + (revision ? ` · based on ${revision}` : "")
                + (stale ? " · Earlier diff: description has not been updated for the current revision." : ""),
            body: draft?.body,
        },
        overall,
        unplaced: active.filter(t => !placed.has(t.threadId)),
        active: empty ? null : active,
        done,
        showDiscussion: !empty || overall.length > 0 || hasOverviewDraft,
        showNoComments: !empty && overall.length === 0,
        showComposer: !empty || hasOverviewDraft,
        discussionLabel: empty ? "Discuss this review" : "Discuss the change or request description edits",
        placeholder: empty ? "Discuss this review…" : "Ask to revise the description, discuss the design, or request a change…",
    };
}
