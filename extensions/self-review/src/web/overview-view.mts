import type { Review } from "../../types/review.js";

export function overviewViewModel(review: Review, fileCount: number | undefined) {
    const empty = fileCount === 0;
    const draft = review.description;
    const stale = draft && draft.revisionId !== review.currentRevisionId;
    const revision = draft?.revisionId;
    const previous = empty && stale;
    return {
        empty,
        description: empty && !draft ? null : {
            heading: previous ? `Previous overview${revision ? ` · ${revision}` : ""}`
                : empty ? "Saved overview" : "Change overview",
            historyKey: previous ? `overview:${review.reviewId}:${draft.version}` : null,
            metadata: "Local PR-style draft; not synced to the published PR."
                + (draft ? ` v${draft.version}` : "")
                + (revision && !previous ? ` · based on ${revision}` : "")
                + (stale && !empty ? " · Earlier diff: description has not been updated for the current revision." : ""),
            body: draft?.body,
        },
        discussionLabel: empty ? "Discuss this review" : "Discuss the change or request description edits",
        placeholder: empty ? "Discuss this review…" : "Ask to revise the description, discuss the design, or request a change…",
        noThreads: empty ? "No active threads." : "No active threads. Select lines in a file to comment.",
    };
}
