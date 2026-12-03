# Agentic review runs

A run reviews one pinned revision. Its stored `completed` state means review
and consensus finished, not that every [published finding](agentic-findings.md)
was fixed. The displayed work status below tracks that remaining work.
The checkout can advance while the run keeps its original revision, reports,
model selection, guidance, policy, and bundled-skill provenance.

## Stored run states

`AgentReview.start` checks the current revision, a nonempty diff, the selected
reviewers, and the absence of another active run before creating a run.
`sending`, `queued`, `running`, and `stopping` all block a replacement.

```mermaid
stateDiagram-v2
    [*] --> sending: accepted request
    sending --> queued: host acknowledges kickoff
    sending --> running: root joins or direct workers start
    queued --> running: root joins / reviewer input
    running --> completed: valid unanimous finalization
    sending --> failed: dispatch or abandoned claim failure
    sending --> stopping: Stop
    queued --> stopping: Stop
    running --> stopping: Stop or coordination failure with outstanding work
    stopping --> stopped: shutdown confirmed after user Stop
    stopping --> failed: shutdown confirmed; no successful reports
    stopping --> partial: shutdown confirmed; some successful reports
    running --> failed: failure with no outstanding work or successful reports
    running --> partial: failure with no outstanding work; some successful reports
```

| Stored state | Meaning and exit guard |
|---|---|
| `sending` | Persisted request; kickoff or direct launch has not been acknowledged. An early join/result must not be regressed to queued. |
| `queued` | Host acknowledged the kickoff, not proof it has executed. A positively withdrawn queued request can stop without launching reviewers. |
| `running` | Review/discussion/voting is underway. Initial reports alone do not complete a consensus run. |
| `stopping` | New launch/message admission is closed. Outstanding launches, sends, and workers must be reconciled before restart. |
| `stopped` | User Stop completed with the required transport/shutdown evidence. |
| `failed` | Dispatch/coordination failed with no successful initial report. Read the recorded error; it is not a clean review. |
| `partial` | Some reports succeeded but the run did not complete. The UI calls this **Incomplete**. |
| `completed` | Finalization validated the participants, groups, and ballots and persisted the report. Findings may still need decisions or fixes. |
| `closed` | Retained historical state recognized by the model/UI; the current launch/finalization flow does not emit it. |

There are separate progress dimensions: a reviewer's initial result is
`completed` or `failed`, while **Report ready** in the UI means that result is
saved but the run still awaits consensus. Triage has its own states:
`requested`, `discussing`, `completed`, and `failed`. A triage error does not
rewrite a completed review as a successful implementation.

## Displayed work status

The Agent reviews header and run picker use the same view-model status. For a
stored `completed` run, they inspect all outstanding findings, regardless of
the current model or finding filter, in this order:

| Label | Evidence |
|---|---|
| **Fixes in progress** | An outstanding finding has a user request being processed, including read-only rechecking and the single-writer edit step. |
| **Fixes queued** | An outstanding finding has a request saving or queued for delivery. |
| **Deciding fixes** | The triage child has been requested or is discussing what to fix. |
| **Needs attention** | Outstanding findings remain without active delivery, or triage failed. This includes approvals, questions, blocked fixes, and failed/no-reply deliveries. |
| **Completed** | No outstanding findings or pending/failed triage remain. |

These are derived labels, not new stored run states. Reviewer timing, cost, and
Stop still belong to the review transport. A verified outcome removes a finding
from outstanding work once pending requests are answered; a blocker does not.
Changing code alone leaves this result intact and needs no action; the toolbar
only offers an optional **Rerun on rN** for the current revision.

Approving a finding is an explicit, idempotent request to implement it, not a
claim that it has already been fixed. Approval requires an actionable confirmed
finding, an available revision, and an active thread; changed finding context
must be rechecked before approval. Usefulness feedback (`useful` or
`not-useful`) is stored independently of the discussion status and does not
change the review run's lifecycle.

## Default transport: review sub-sessions

These are coordinated chat children, not cloned worktrees. Their names use the
pinned revision: **Agentic review r12**, **Review: model**, and **Consensus**.
The root/consensus coordinate; the selected reviewers perform the review.

```mermaid
sequenceDiagram
    participant Owner as Owning conversation
    participant Provider
    participant Root as Root child
    participant Reviewers as Reviewer children
    participant Consensus as Consensus child
    Provider->>Owner: one kickoff with exact create_session arguments
    Owner->>Root: create_session once
    Root->>Provider: join_agent_review(one-time grant)
    Provider-->>Root: pinned brief/diff and reviewer requests
    loop each model, launched in parallel
        Root->>Provider: begin_agent_review_launch(reviewer, model)
        Root->>Reviewers: create_session(exact model)
        Root->>Provider: record_agent_review_session(actual ID)
        Reviewers-->>Root: initial findings and Spec/Standards summary
        Root->>Provider: report_agent_review(model, report)
    end
    Provider-->>Root: consensus brief after all successful reports
    Root->>Provider: begin_agent_review_launch(consensus)
    Root->>Consensus: create_session
    Root->>Provider: record_agent_review_session(actual ID)
    Consensus->>Provider: send_agent_review_message(discussion, then votes)
    Provider->>Reviewers: admitted messages
    Reviewers-->>Consensus: independent responses
    Consensus-->>Root: groups, all ballots, fix/skip/ask decisions
    Root->>Provider: finalize_agent_review
    Provider-->>Owner: eligible fix delivery through ordinary comments
    Root-->>Owner: result and questions; keep/archive children per policy
```

The provider writes `reviewer.md` and `changes.diff` in the run's local data
folder before the kickoff, then `consensus.md` after the initial reports.
Reviewers read those files; they need no canvas extension. Root and consensus
open their own canvas instances for the run's actions.

| Transition | Owner and invariant |
|---|---|
| Join root | `join_agent_review` redeems a one-time grant. The owner cannot join its own run; another root is refused. Repeating the same root's join is idempotent. |
| Reserve launch | Only the joined root calls `begin_agent_review_launch`, while running, before creating each reviewer/consensus child. A pending reservation may already represent a real child. |
| Record child | The root records the actual returned session ID once per role/model. Late registration remains allowed during stopping so shutdown can account for it. |
| Creation refusal | `notCreated` settles a reservation only when creation is known not to have happened. An ambiguous timeout is not such evidence; keep the reservation instead of creating a duplicate. |
| Report | Root associates each actual sender with its recorded model. Report digests make exact retries idempotent; different/late replacement reports are rejected. |
| Consensus | All initial reports must succeed. The registered consensus child uses provider-owned, stop-aware dispatch for discussion and voting. |
| Finalize | Root supplies the real participants, groups, and ballots. Every candidate must be accounted for; only unanimous groups publish findings. Missing/malformed results cannot become success. |

Selected models are never silently substituted. `copilot-fusion` explicitly
uses the host's Auto/Fusion tier. Reviewers, root, and consensus are instructed
to remain read-only; the provider's recorded policy separately controls delivery
of eligible fixes to the coding conversation. Host permissions still apply.

The root and consensus may be idle while waiting for replies. **Idleness is not
failure**, even without a summary. A reported failure or an actual host session
error is evidence for failure finalization.

## Stop and failure draining

Stop changes state under the store lock before sending shutdown instructions.
Once stopping, new reviewer/consensus launches and follow-up sends are refused,
and late results cannot publish a successful report.

Before confirming a sub-session stop, the provider requires:

1. Every launch reservation settled by a recorded child or verified
   `notCreated` result.
2. Every admitted discussion/voting send settled. Unknown delivery leaves a
   visible blocker in `pendingMessages`.
3. Each recorded reviewer/consensus child's latest lifecycle log event is
   shutdown, not merely idle. Malformed or incomplete records invalidate
   earlier shutdown evidence until a later valid shutdown record is read.

The root archives its children and calls `complete_agent_review_stop`. It stays
available to reconcile launch reservations; repeated Stop sends reconciliation
back to that same root. If the owner confirms instead, the joined root must
also have shut down. Before any root joins, the kickoff instructs the owner to
archive any root it created before confirming.

A missing shutdown log, unavailable root, unknown creation result, or uncertain
message delivery keeps the run **Stopping** and blocks restart. Report the
specific blocker rather than treating an empty queue or idle session as proof.
The provider cannot infer the outcome of an unacknowledged host request.

Coordination failure uses the same barrier when work may exist. After draining,
the stored error and successful-report count determine **Failed** or
**Incomplete**, not **Stopped**. Failure with no outstanding child work can
finish immediately. Normal completion instead honors **Keep the review
sub-sessions afterwards for inspection** (on by default); Stop requires
shutdown regardless of that preference.

## Background reviewers and recovery

**Where reviewers work** can select background agents in the owning
conversation. When the host supports direct tasks, `ReviewTaskRunner` owns
launches, independent reviews, discussion, voting, cancellation, and attributed
usage. Direct starts and follow-up sends share the store-locked admission
boundary with Stop; host responses are awaited outside that lock. It waits for
in-flight starts/sends before draining and retires idle voters before
finalization releases the run lock. The prompt-driven path is retained for
hosts/selections that need it.

After a successful background review with published findings and discussion
enabled, the provider requests one separate read-only triage child. The owner
registers its actual ID through `record_review_triage`, then records that child's
decisions for every published finding. This moves triage from requested to
discussing to completed, or to failed with an error. Reuse an already registered
child; an ambiguous creation outcome does not justify another. Sub-session
reviews perform triage inside their consensus child instead.

Recovery is evidence-based, not a universal restart: a dead provider's sending
claim fails explicitly; abandoned direct workers enter stopping and are drained.
For prompt-driven stopping runs, completion also requires acknowledgment,
consumed/failed kickoff evidence, and an idle owning session. Legacy recovery
checks the exact kickoff in its owner's history. Existing sub-session launch
or delivery uncertainty is not erased by an upgrade.

## Timing, cost, and evidence

Sub-session usage comes from each child's own event log, including root and
consensus, without requiring the extension there. Working time sums each
message's start to its last assistant/tool event, excluding idle gaps; the
first reviewer turn is review, later turns are discussion/voting. Root and
consensus time is shown after completion. Wall-clock duration is separate.
Missing usage produces a subtotal or unavailable value, not invented zero.
Run cost excludes implementing the fixes.

- [Run model](../../extensions/self-review/types/review.d.ts): `AgentReviewRun`,
  results, launch reservations, sessions, and pending messages.
- [Provider](../../extensions/self-review/src/lib/agent-review.mts): `start`,
  `join`, `beginLaunch`, `recordSession`, `sendConsensusMessage`, `report`,
  `finalize`, `stop`, `stopBlockers`, `acknowledgeStop`, `recover`, `recordTriage`;
  generated kickoff and root steps are the executable choreography.
- [Background runner](../../extensions/self-review/src/lib/reviewer-tasks.mts):
  `execute`, `retireReviewers`, `drain`.
- [Regression tests](../../extensions/self-review/test/agent-review.test.mts):
  one-root grant, role registration, Stop during launch/discussion/voting,
  late results, uncertain dispatch, failure draining, verified creation refusal,
  restart blocking, exact-kickoff recovery, and usage-log interpretation.
