import { randomUUID } from "node:crypto";
import { ReviewError, assertNotArchived } from "./review-service.mjs";
import type { ReviewService, Review, ReviewMessage } from "./review-service.mjs";
import { automaticApprovalStatus, isActionableFinding } from "./agent-review.mjs";
import type { AgentReviewRun } from "../../types/review.js";

const now = () => new Date().toISOString();
const invalid = (message: string) => new ReviewError("invalid_input", message);
const conflict = (message: string) => new ReviewError("conflict", message);

function runIn(review: Review, runId: unknown): AgentReviewRun {
    const run = review.agentReviews?.find(candidate => candidate.runId === runId);
    if (!run) throw new ReviewError("not_found", `Agent review ${runId} not found.`);
    return run;
}

export class FindingOutcome {
    constructor(
        private readonly service: ReviewService,
        private readonly owner: () => string | undefined,
    ) {}

    async approve(reviewId: string, threadId: string, revisionId?: string, automatic = false, revalidate = false) {
        await this.service.refresh(reviewId);
        const result = await this.service.store.updateReview(reviewId, review => {
            const thread = review?.threads.find(candidate => candidate.threadId === threadId);
            if (!review || !thread?.agentReview) throw invalid("Only agent review findings can be approved.");
            assertNotArchived(review, threadId);
            if (automatic) {
                const owner = this.owner();
                if (!owner) throw conflict("No owning conversation is available.");
                const run = runIn(review, thread.agentReview.runId);
                const status = automaticApprovalStatus(review, run, thread.agentReview, owner);
                if (status === "ineligible") throw conflict("This finding has no automatic approval.");
                if (status === "superseded") {
                    throw conflict("A newer review supersedes this finding's automatic approval. Recheck and approve it explicitly if it is still needed.");
                }
            }
            if (thread.agentReview.approvalMessageId) {
                return { write: false, value: { threadId, messageId: thread.agentReview.approvalMessageId } };
            }
            const metadata = thread.agentReview;
            if (!isActionableFinding(metadata)) {
                throw conflict("Only confirmed, actionable findings with evidence can be approved. Discuss this assessment or run a fresh review.");
            }
            if (!review.currentRevisionId || !review.revisions.some(revision => revision.revisionId === revisionId)) {
                throw conflict("The requested revision is unavailable. Refresh before approving this finding.");
            }
            const needsRecheck = metadata.revisionId !== review.currentRevisionId
                && !(metadata.fileCheck?.revisionId === review.currentRevisionId && metadata.fileCheck.unchanged === true);
            if (needsRecheck && !automatic && !revalidate) {
                throw conflict("This finding's context has changed. Use Recheck & apply to validate it against the current code before implementing.");
            }
            if (thread.status !== "active") throw conflict("Reopen the thread before approving it.");
            const message: ReviewMessage = {
                messageId: `m-${randomUUID()}`, author: "user", createdAt: now(), reviewIntent: automatic ? "auto-approve" : "approve",
                body: `${automatic ? "Automatically approved by the run's fix policy." : "Approved."} `
                    + (needsRecheck ? "Recheck this finding against the current code before implementing it. " : "")
                    + "Implement this model suggestion, preserving intended behavior. Verify it and reply in this thread. If the suggestion is unsafe or no longer applies, explain rather than forcing it.",
                delivery: { state: "saving", attempts: 0, claimPid: this.service.pid },
            };
            thread.messages.push(message);
            thread.agentReview.approvalMessageId = message.messageId;
            return { review, value: { threadId, messageId: message.messageId } };
        });
        this.service.changed(reviewId, "message");
        return result;
    }

    async rateFinding(reviewId: string, threadId: string, usefulness: unknown) {
        if (usefulness !== "useful" && usefulness !== "not-useful") {
            throw invalid("Usefulness must be useful or not-useful.");
        }
        await this.service.store.updateReview(reviewId, review => {
            const thread = review?.threads.find(candidate => candidate.threadId === threadId);
            if (!review || !thread?.agentReview) throw invalid("Only agent review findings can be rated.");
            assertNotArchived(review, threadId);
            if (thread.agentReview.usefulness === usefulness) return { write: false };
            thread.agentReview.usefulness = usefulness;
            return { review };
        });
        this.service.changed(reviewId, "agent-review");
    }
}
