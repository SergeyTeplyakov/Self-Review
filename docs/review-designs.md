# Agent reviews layout

Status: implemented. **Dense run** is the production **Agent reviews** page.
It and three alternatives were compared on the same real review in a temporary
design lab; the lab and its screenshots were removed once Dense run was chosen. Its
code remains in the branch history (commit `8f5134a`) for reference.

## The problem is hierarchy, not disclosure widgets

A developer opens a review to decide whether the change is better and what to
do next. The earlier screen instead started with how agents ran the review.
Coverage paragraphs occupied the first screen, the same finding occurred under
several models and again under consensus, and the developer had to discover
which nested section contained an actionable result.

Adding more fields to the run header does not solve this. Nor does opening every
model report: that reveals more process before revealing the work.

The design should answer, in order:

1. **Was this worthwhile?** What was found, what still needs attention, what
   changes were reported, and how much time and usage it consumed.
2. **What is the issue?** Severity, file, concise description, reviewed code,
   and a proposed or reported fix, without searching through a transcript.
3. **Why should I trust that?** Evidence, verification, attribution, reviewer
   disagreement and the original report, available on demand.
4. **Which models helped?** Original discoveries, shared discoveries and
   rejected proposals, separately from votes agreeing with someone else's work.

### Deliberately absent from the first screen

- Coverage narratives and standards/spec boilerplate.
- Root/reviewer/consensus session mechanics, IDs and full revision hashes.
- Repeated "published" and unanimous-vote labels on every published finding.
- Every model's copy of the same issue.
- Raw discussion transcripts and rejected candidates.
- Unqualified percentages that imply independently established correctness.

These are not deleted. They belong in an audit detail, not the main reading path.
Severity and file/location, in contrast, belong on every finding row.

## The chosen layout: Dense run

An evolution of the earlier dense run page, rebuilt around one checklist a
developer brings to a finished review. Everything on it is visible without a
click, in the order the questions are asked:

| Question | Where it is answered |
|---|---|
| How useful was the review? | The model table keeps the **Useful** counts and bars, with a total row. |
| How many issues, how severe, resolved? | Header: `0/10 remaining`, merge-priority counts and a **Criticality** breakdown (for example `Criticality: 1 Critical · 4 High · 3 not rated`). Fixed findings and evidence-backed no-change outcomes no longer count as outstanding work, even with open discussions. Within each priority group, findings are sorted by criticality. |
| How effective was simplification? | When Ponytail ran, the header shows **Estimated …% fewer added lines** or **Not estimated**. The baseline is the reviewed revision's added lines. Agreed proposals count once; subtract the replacement lines (including new helpers) from the added lines each proposal would remove. Overlapping or missing estimates do not produce a percentage. |
| How did each model contribute? | Model rows distinguish proposals, published contributions and vote-only findings from usefulness ratings. Click a model chip to filter to its published findings and coauthors, or expand its vote-only count and select a finding proposed by others. Shared findings count once in the run total. |
| How long and how expensive? | The header ends with attributable AI credits, then wall-clock duration. Model rows distinguish elapsed request-to-report time from measured sub-session work. Missing billing reads **Cost unavailable**, not zero. |
| What is this issue? | Each row shows merge priority, category (bug, simplification, suggestion), **criticality** (when rated), **confidence**, and the proposing models above the title and file. Expand it for the problem, reviewed code, fix report and individual ballots, without repeating the row. |

Coverage, verification, unpublished candidates and provenance stay in one
collapsed **Review log**, which also defines each column and badge. The run
picker is the only dropdown, like the commit picker. All five model-table
columns remain visible at narrow widths, with the time and credit columns
aligned under their headings.

**Criticality is not confidence or merge priority.** On new runs each agreeing
reviewer rates the consequence *if the finding is real and left unfixed*:
**Critical** for a security exposure, data loss or corruption, **High** for
serious harm such as a core workflow becoming unusable or silently producing
wrong results, **Medium** for a materially wrong result or a disrupted workflow
with a workaround, and **Low** for minor friction or a cosmetic or
maintainability cost. The published criticality is the median rating, choosing
the less critical of the two middle ratings for an even ballot. A row shows
**Criticality: High** and so on only when every agreeing reviewer rated it. If a
reviewer cannot establish the consequence, or an older ballot has no rating, the
row shows no criticality badge and the header counts it as **not rated**; older
findings are never rescored. Individual votes and reasons are under
**Evidence & attribution**. Criticality never changes the approval gate.
Confidence is derived from assessment and agreement. Tokens are not recorded;
only AI credits are shown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-reviews-dark.png">
  <img alt="Agent reviews for a completed run: state, findings by merge priority and criticality, simplification estimate, AI credits and duration above a per-model table, then findings with one expanded to its problem, reviewed code and reported fix." src="images/agent-reviews-light.png">
</picture>

## Alternatives considered

- **Outcome brief.** An editorial result headline followed by findings, with
  simplifications, contribution and the log as peer tabs. Calmer, but model
  attribution and duration sat one interaction away.
- **File workbench.** Findings grouped by file beside one selected problem,
  reviewed code and fix. Strong for inspecting many findings in a row, but it
  needs width the narrow canvas rarely has and pushed outcomes down.
- **Review scorecard.** Found, fixed and open counts, attributed usefulness and
  a per-model table ahead of the drilldown. Useful as a retrospective, but it
  added interpretation before code and drifted toward a dashboard.

Dense run was chosen because it keeps the density of the earlier page, shows
every model's usefulness, time and credits without a click, and answers the
whole checklist above on one screen. Severity, criticality and confidence sit
on each finding row; the run picker is the only dropdown.

## Evidence contract

These are the meanings the page relies on; a layout change must not alter them.

| Question | What the existing record establishes | What it does not establish |
|---|---|---|
| How many issues? | Distinct published finding threads, not summed model reports. Category remains separate from severity. | All defects present in the change. |
| How useful? | Explicit human useful/not-useful votes override agent fix/skip assessments. Show which source rated and how many are unrated. | Consensus alone is not usefulness or correctness. |
| What remains to address? | Active findings without a reported fix or evidence-backed **Already fixed** / **No longer applies** outcome. Outcomes retain their evidence and open discussions; a later unresolved outcome makes the finding outstanding again. | Closing a discussion is not proof of a code fix. A recorded outcome is not independent verification. |
| Simplification percentage? | The page estimates net lines saved by confirmed simplifications / added lines in the pinned revision. For duplicate proposals it uses the most conservative available estimate once. | Measured savings, complexity, time saved, or acceptance rate. |
| Model contribution? | Which model originally proposed a published finding, which findings were shared, original proposals and their outcomes. | Every model agreeing with a finding did not independently discover it. Shared discoveries cannot be added as unique totals. |
| Time? | Run wall-clock time; per-session working time where recorded. | Sum of parallel durations is not elapsed time. |
| Cost and tokens? | Recorded AI credits, explicitly partial or unavailable. | The current stored usage shape does not contain token counts. Credits cannot be converted into tokens. |
| Code and fix? | Pinned anchor/selected code or hunk; agent response and verification; original evidence. | A generated before/after patch must not be invented from prose or from unrelated current code. |

Missing evidence gets a compact "Not recorded" or "Not measured", not a zero
and not a fabricated percentage. Findings identify their reviewed revision;
their code is not silently presented as the current checkout. A completed run
keeps its result after code changes, with only an optional **Rerun on rN**. Applicability
is rechecked per finding against relevant code and contracts, not inferred
from revision or anchor changes. **To address** and **Addressed** separate
remaining work from reported outcomes without closing discussions.

## Cases a layout must handle

The layouts were compared on the same real run and on isolated fixtures for:

- Completed with all findings resolved and fix reports.
- Open findings mixed with resolved and skipped findings.
- A failed or running review: no premature score or "clean" conclusion.
- No findings, no ratings, missing usage, older reports without candidates.
- Duplicate model proposals, a rejected group, and a model with no discoveries.
- No simplification, proposed but unagreed opportunities, and agreed ones.
- Narrow canvas, keyboard-only navigation, returning from code, and refresh.

At each viewport ask: can a developer find the remaining work without scrolling
through coverage? Is every finding attributable to a file and severity? Can
they inspect code and fix without losing their place? Is anything visible that
does not help the current decision?

## Scope

The page reads the existing domain model through view models
(`src/web/agent-reviews-view.mts` and `src/web/agent-run-view.mts`); it does not
rewrite reviews. Starting, stopping, approving, discussing, rating and
resolving use the same actions as the rest of the canvas.

## What other review tools informed

This is not an attempt to reproduce a vendor dashboard. The useful common
pattern is separation of outcomes, code context and diagnostics:

- [GitHub: reviewing proposed changes](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request)
  anchors review in files and code, and collapses files marked Viewed.
- [GitHub: commenting on a PR](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/commenting-on-a-pull-request)
  makes resolution a conversation operation. It does not establish that a bug
  was fixed.
- [Graphite: AI review comments](https://graphite.com/docs/ai-review-comments)
  describes location, the problem, why it matters and a concrete fix.
- [Graphite: AI reviews](https://graphite.com/docs/ai-reviews)
  separates overview metrics from the comment feed and defines accepted issues
  as ones that led to code changes.
- [CodeRabbit: PR walkthroughs](https://docs.coderabbit.ai/pr-reviews/walkthroughs.md)
  separates the walkthrough from inline findings; review diagnostics are
  collapsed and off by default.
- [CodeRabbit: understanding findings](https://docs.coderabbit.ai/change-stack/findings.md)
  (preview) distinguishes severity, category and other axes, and warns that
  skipped or failed reviews are not evidence of no problems.
- [Gerrit: review UI](https://gerrit-review.googlesource.com/Documentation/user-review-ui.html)
  separates Comments, Checks and Change Log; comments can be paired with diff
  snippets and filtered to unresolved ones.

Primary-source documentation was examined on November 26, 2026. Research was
text-based, not a usability trial of these products. The inspected sources do
not establish a standard for multi-model contribution, token cost per review,
or percentage of code simplified. Those parts of this design are our own
proposals and must be judged against the evidence contract above.

We intentionally did **not** copy a merge-readiness score or impose new gates:
we lack an agreed threshold and independent evidence for those claims.

## What the real review taught us

The alternatives were compared on a real completed run on `r139`, not on
fabricated ideal data. It contained ten published findings and ten agent change
reports, but no human usefulness votes. A large "100%" without that attribution
would disguise agent self-assessment as an independent quality score. This is
why **Useful** shows counts, with useful, not useful and not rated kept apart.
The screenshot above uses labeled sample data instead, so it can show every
section without publishing a private review.

The model comparison showed thirteen original proposals, with overlaps and an
unpublished group, rather than thirteen unique bugs. The useful distinction is
sole versus shared **discovery**; consensus votes are supporting evidence. Fix
reports attach to those discoveries, not to the identity of the implementer.
The compact model table shows **Useful** and **Simplifications**; contributor
chips on each finding show which models proposed it. Original proposal counts
and consensus decisions remain in the review record. Simplification still
shows an estimated reduction in added lines rather than the share of proposals
that were agreed.

The layouts were exercised at 1440, 900, 600 and 390 pixel viewports in light and
dark themes, and with running, failed, no-findings, missing-usage, mixed
open/fixed and human-vote fixtures.

Remaining product decisions are intentionally not implemented: how to verify a
fix independently and whether token counts can be collected by each transport.
Those require changes to the domain model and business logic.
