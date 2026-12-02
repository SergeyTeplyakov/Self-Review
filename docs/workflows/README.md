# Review workflows

Read the document for the behavior you are changing, rather than treating every
visible status as one state machine.

| Workflow | Read when changing |
|---|---|
| [Agentic findings](agentic-findings.md) | Publication, fix policy, approval, relevance checks, completion, reopening, usefulness, or discussion/action counts. |
| [Agentic review runs](agentic-review.md) | Pinned reviews, root/reviewer/consensus creation, discussion and voting, Stop, failure draining, or recovery. |
| [Comment processing](../comment-processing.md) | Delivery attempts, parallel read-only analyses, the single-writer edit slot, or resend. Its future-design section is not the current contract. |
| [Completed reviews](../../README.md#how-it-works) | A merged PR's delivered diff, archived discussions, or held follow-up drafts. |

A **run** can be stored as completed while its **findings** still need work;
its displayed status follows that work, such as **Fixes in progress** or
**Needs attention**. A comment can be **replied** with a blocker while its
**thread** remains active. A **revision** can advance without invalidating either the run's report or an
approved fix. Keep these distinctions in state transitions and user-facing
labels.

The [domain glossary](../../GLOSSARY.md) defines the terms. The
[architecture](../architecture.md) assigns persistence and transitions to the
provider, derived screen state to view models, and presentation to the renderer.
The documents below describe implemented behavior, with source and test
references; diagrams are not additional stored state.
