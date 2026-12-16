# Self-Review

## Language

**Revision**: A snapshot of a review's diff, named within that review (for example, `r12`). It can include uncommitted changes, so its name is not a Git commit hash.

**Review scope**: The comparison being reviewed: **All changes** against the branch base or **Uncommitted changes** against the latest commit. Each has its own revisions and discussions.

**File filter**: A way to narrow the file tree within a review. It does not change the review scope or what agents analyze.

**Since last review**: A file filter for current files whose diff changed since the revision of the last completed agentic review run in this scope.

**Agentic review run**: One attempt to review a pinned revision. Two runs can review the same revision; their run IDs distinguish the attempts, not the diff they reviewed.

**Finding**: A claim raised by a reviewer, such as a defect or simplification opportunity. Equivalent claims can be consolidated before publication; each published finding starts one discussion.

**Discussion**: The conversation about one finding, question, or request, including its replies and decisions. A person can start a discussion without an agent finding. Replies and additional reviewers do not create extra discussions.

**Thread**: The code and stored-data name for a Discussion (`ReviewThread`, `threadId`), not a separate user-facing concept.

**Active discussion**: A discussion with work still requiring action in the current review. Completed, ignored, and stale historical work does not count as active; an accepted unfinished request stays active across code changes.

**Finding applicability**: Whether a finding's claim and proposed remedy still hold in the current relevant code and requirements. A different revision, line movement, or unrelated edit does not by itself make a finding inapplicable.

**Finding outcome**: The reported result of checking or acting on a finding: a fix, an already-satisfied requirement, or a claim that no longer applies. It records what happened, not independent proof of correctness.

**Resolved discussion**: A discussion whose request is complete, with its history retained. A verified fix needs no separate resolution decision; a new request can reopen the discussion.

**To address**: The UI filter for active discussions, rather than every discussion retained in history.
