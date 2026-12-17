# Agentic findings

This is the lifecycle of a published suggestion, not the lifecycle of its
[review run](agentic-review.md) or a comment's
[delivery attempt](../comment-processing.md#comment-lifetime).

A **finding** is the issue raised; its **discussion** is the conversation about
that issue. Each published finding starts one discussion, even when several
reviewers proposed it. A person can also start a discussion without an agent
finding. Replies, votes, and duplicate proposals are not extra discussions.

## Separate the states

| Record | Meaning |
|---|---|
| `ReviewThread.status` | `active`, `resolved`, `wontfix`, or `closed`: the discussion's disposition. |
| `FindingMetadata` | Pinned revision, evidence, assessment, votes, triage, usefulness, approval, and reopening boundary. |
| `ReviewMessage.delivery` | Whether a user's request was sent and answered; `processing` can have an analyzing, ready, or applying phase. |
| Agent reply `outcome` and `verification` | What the agent reports it did, and its evidence. The canvas does not independently execute the verification. |
| `findingApproval(...)` | Derived eligibility: ready, revalidate, blocked, approved, addressed, closed, or outdated. These are not extra thread statuses. |

```mermaid
stateDiagram-v2
    [*] --> active: unanimous finding published
    active --> active: triage / approve / deliver / discuss
    active --> resolved: verified addressed reply; no unanswered user requests
    active --> resolved: explicit Resolve
    active --> wontfix: explicit status choice
    active --> closed: explicit status choice
    resolved --> active: Reactivate or new user reply
    wontfix --> active: Reactivate or new user reply
    closed --> active: Reactivate or new user reply
```

Archived PR discussions are outside this diagram: they retain their disposition
and cannot be reactivated. **Start follow-up** creates a separate held draft.

## Publication and decisions

Reviewers first report candidates privately to the run. Consensus groups only
equivalent claims/remedies and publishes a thread only when every selected
reviewer agrees. The published thread retains each contribution, anchor,
evidence, and vote. Disagreed or uncertain candidates stay in the run log.
Publication does not itself approve an edit.

For runs with discussion enabled, consensus (or a registered post-review child
for background reviewers) records one decision per published finding:

| Decision | Consequence |
|---|---|
| `fix` | Recommended in-scope work; automatic delivery still depends on the run's policy and eligibility. |
| `skip` | Retained for inspection, excluded from outstanding unapproved work. |
| `ask` | A specific question for the user; no automatic fix. |

**After the review** is recorded on the run, not looked up anew whenever a
finding is displayed:

| Setting | Stored mode | Automatically approved |
|---|---|---|
| Apply all eligible findings | `auto` | Eligible fix decisions at every actionable merge priority. |
| Apply Required and Critical findings only | `required` | Eligible fix decisions whose final merge priority is Required or Critical. |
| None | `ask` | Nothing; discussion still happens. |
| Read-only review | `off` | Nothing; no post-review triage. |

Eligibility requires a confirmed, actionable assessment, source/baseline/
validation evidence, and no final FYI vote. A human **Not useful** vote excludes
automatic approval. Changing defaults does not reprocess earlier runs.
Reopening completed work also does not replay its old automatic decision.

**Useful / Not useful** is independent of completion and approval. A human
rating takes precedence over triage (`fix` is useful, `skip` is not useful,
`ask` is unrated). Each published finding counts once, including a finding
with several proposing models. Consensus agreement alone is not usefulness.

## Approval, delivery, and relevance

| Trigger | Owner and guard | Result |
|---|---|---|
| Approve | `FindingOutcome.approve`; confirmed, actionable, evidenced, active finding. Ordinary approval is blocked if the finding's context changed. | Persists a user approval message and `approvalMessageId`; the ordinary delivery path sends it. Repeated approval returns the same request. |
| Recheck & apply | `FindingOutcome.approve` with explicit revalidation. | Records approval now. The agent must recheck the finding against current code before applying a still-valid fix. |
| Automatic fix | Owning conversation's provider; recorded run policy and triage must allow it. | Uses the same approval and delivery path. If context changed, the approval also requires a recheck before editing. |
| Discuss | User reply/composer. | Conversation, not permission to implement the proposal. |
| Checkout refresh | `ReviewService.refresh` and relocation. | New revision and locations; original evidence and approved work remain. |

An unchanged complete diff for every contributing file, against the same
baseline, keeps the simple **Approve** fast path across revisions. It is not
proof that a caller or dependency is unchanged. Otherwise the UI offers a
current-code recheck. An anchor marked **Original code changed** is a location
warning, not a semantic conclusion.

In parallel comment mode, the approved request is analyzed read-only and enters
the coordinator's single-writer slot. Unlike ordinary stale comments, the exact
approval message survives revision/anchor changes and is rechecked there.
Check the requirement, affected method/module, callers, contracts, and
dependencies. Adapt a still-valid fix; report evidence-backed **Already fixed**
or **No longer applies** when no edit is needed. A different revision or line
movement alone is insufficient. See [R4 and R5](../comment-processing.md#rules-and-evidence)
for the enforced checks and their limits.

## Completion and reopening

`ReviewService.addMessage` saves the reply, delivery acknowledgements, and
automatic resolution in one store update.

| Reply | Completion rule |
|---|---|
| `changed` | Nonempty verification and every user request answered: resolve the active thread. |
| `already-fixed`, `no-longer-applies` | Finding-only outcomes; current-code evidence is required. Resolve when every user request is answered. |
| `answered`, `blocked`, `disagreed`, `needs-input`, or an unverified `changed` | No automatic resolution. A reply is not necessarily a completed fix. |

A reply to an earlier request cannot close a newer unanswered follow-up.
A submitted batch reply acknowledges all requests in that thread from the
same batch; another batch or held draft remains independent. Explicit closed
dispositions and archived PR history are preserved, including when a
pre-merge request receives a late reply.

**Fixed**, **Already fixed**, and **No longer applies** are addressed outcomes,
not instructions to press Resolve again. The detail keeps the outcome,
verification, votes, and discussion history. Older records are not bulk
resolved on load, and a report without verification is not treated as an
addressed finding.

**Reactivate** or a new user reply reopens a completed discussion. The provider
records `reopenedAfterMessageId` on a finding and retires a completed approval:
earlier outcomes stay in history but cannot make the reopened request look
fixed. An in-flight approval is retained rather than duplicated. A reopened
finding needs a new explicit approval to reapply it; viewing or reopening alone
does not launch a new fix.

## Counts and historical work

**Active/total discussions**, for example **0/23 discussions**, uses the same
meaning in the sidebar, folded file headers, run summary, and run picker.
The first number is work still requiring action; the second counts discussion
threads once, including fixed, resolved, closed, ignored, and stale history.
Fixing the last active issue changes **1/23** to **0/23**; reopening it restores
**1/23**, without adding a discussion. There is no separate badge repeating the
active count. Standalone run reports are not discussions, and unpublished
model candidates are not counted. On an empty diff the sidebar hides counts
with no work requiring action; the underlying totals are unchanged.

An unapproved finding from a superseded run, one with an outdated anchor, a
skipped finding, or one rated not useful is not outstanding work. An approved
unfinished request remains work across revisions and later runs. A failed or
running replacement does not supersede the latest completed review.
Overview counts review-wide/unplaced threads; file/folder counts follow paths.
These scopes overlap: their totals are not additive.

## Evidence and regression coverage

- [Stored model](../../extensions/self-review/types/review.d.ts):
  `FindingMetadata`, `ReviewThread`, `ReviewMessage`, `MessageDelivery`.
- [Provider](../../extensions/self-review/src/lib/agent-review.mts):
  `finalize`, `recordTriage`, `recommendedForAutoFix`, `approve`, `rateFinding`.
- [Reply persistence](../../extensions/self-review/src/lib/review-service.mts):
  `addMessage`, `reactivateThread`, `setThreadStatus`, `relocateThreads`.
- [Finding view model](../../extensions/self-review/src/web/agent-reviews-view.mts):
  `findingResolution`, `findingApproval`, `findingNeedsWork`;
  [thread view model](../../extensions/self-review/src/web/thread-view.mts):
  `sidebarCounts`, `threadView`.
- [Provider tests](../../extensions/self-review/test/agent-review.test.mts):
  evidence-backed rechecks/reopening; triage policy and explicit reapproval.
- [Integration tests](../../extensions/self-review/test/integration.test.mts):
  verified completion, pending follow-ups, unverified replies, and late replies
  into archived PR history.
- [View-model tests](../../extensions/self-review/test/unit.test.mts):
  active/total counts, missing verification, reopening, and pending replies.
