# Review experience design lab

Status: exploratory, not a replacement for the existing Agent reviews page.
Four read-only alternatives run on the same review data and preserve the
existing page as a fifth comparison. **D · Dense run** is the default in the lab;
no design is selected for production yet.

## The problem is hierarchy, not disclosure widgets

A developer opens a review to decide whether the change is better and what to
do next. The current screen instead starts with how agents ran the review.
Coverage paragraphs occupy the first screen, the same finding occurs under
several models and again under consensus, and the developer must discover
which nested section contains an actionable result.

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

## Four competing designs

### D. Dense run (default in the lab)

An evolution of the earlier dense run page, rebuilt around one checklist a
developer brings to a finished review. Everything on it is visible without a
click, in the order the questions are asked:

| Question | Where it is answered |
|---|---|
| How useful was the review? | The model table keeps the **Useful** counts and bars, with a total row. |
| How many issues, how severe, resolved? | Header: `0/10 active`, merge-priority counts and a **Criticality** breakdown (for example `Criticality: 1 Critical · 4 High · 3 not rated`). Within each priority group, findings are sorted by criticality. |
| How effective was simplification? | When Ponytail ran, the header shows **Estimated …% fewer added lines** or **Not estimated**. The baseline is the reviewed revision's added lines. Agreed proposals count once; subtract the replacement lines (including new helpers) from the added lines each proposal would remove. Overlapping or missing estimates do not produce a percentage. |
| How did each model contribute and perform? | Model table: proposed, kept, useful, only-this-model, simplifications, time and AI credits per model, with a total row. Clicking a model chip filters the findings to it. |
| How long and how expensive? | The header ends with total AI credits, then wall-clock duration; the table keeps per-model and per-coordinator time and credits. |
| What is this issue? | Each row shows merge priority, category (bug, simplification, suggestion), **criticality** (when rated), **confidence**, and the proposing models above the title and file. Expand it for the problem, reviewed code, fix report and individual ballots. |

Coverage, verification, unpublished candidates and provenance stay in one
collapsed **Review log**, which also defines each column and badge. The run
picker is the only dropdown, like the commit picker. Below 460 pixels the
secondary model columns (only-this and simplifications) are hidden so each
model's usefulness, time and credits still fit without scrolling.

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
  <source media="(prefers-color-scheme: dark)" srcset="images/review-design-dense-dark.png">
  <img alt="Dense run: status, merge-priority and criticality counts, simplification estimate, credits and duration above a per-model table and findings with criticality and confidence." src="images/review-design-dense-light.png">
</picture>

### A. Outcome brief

An editorial result summary followed immediately by findings. The headline
changes with the run: open work first, a retrospective if there is none.
Findings, simplifications, contribution/usage and the audit log are peer tabs,
not nested phases. Selecting an issue opens its problem/code/fix below its row.

**Best for:** returning to a review and deciding what to do.
**Tradeoff:** attribution is one interaction away; less efficient than a
workbench when inspecting many code excerpts consecutively.
**Default omissions:** model reports, coverage, voting, historic runs' full
contents. The selected run is changeable, but only one is expanded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-design-brief-dark.png">
  <img alt="Outcome brief: a result headline, issues and usefulness, followed by severity-labelled findings with file paths. Model narratives are absent." src="images/review-design-brief-light.png">
</picture>

### B. File workbench

A compact outcome ribbon above a two-pane reading surface. The left pane groups
findings by file with severity and status. The right pane shows one selected
finding's problem, reviewed code, fix report and verification. On narrow panes,
selection switches to a detail view with a visible Back control.

**Best for:** a developer examining code and remedies.
**Tradeoff:** outcomes are less prominent than in the brief; the file list needs
room. Must work in the actual narrow canvas, not just a full-width browser.
**Default omissions:** all findings' full bodies except the selected one; model
transcripts; root/consensus machinery.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-design-workbench-dark.png">
  <img alt="File workbench: findings grouped by file on the left and one selected problem, reviewed code and reported fix on the right." src="images/review-design-workbench-light.png">
</picture>

### C. Review scorecard

An assessment of the review rather than a transcript: findings and reported
fixes, usefulness with attribution, simplification evidence and usage. A model
contribution table distinguishes unique from shared discoveries. Clicking a
metric or contributor narrows the drilldown to the relevant issues.

**Best for:** judging whether the review and model mix paid off.
**Tradeoff:** adds interpretation before code; risks becoming another dashboard.
Keep each metric explainable and avoid speculative "efficiency scores".
**Default omissions:** raw review narratives, full findings until selected,
unjustified rankings or cost-per-bug estimates.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/review-design-scorecard-dark.png">
  <img alt="Review scorecard: found, reported-fixed and open counts, explicitly attributed usefulness, unmeasured simplification impact, and per-model discovery, time and credits." src="images/review-design-scorecard-light.png">
</picture>

## Evidence contract

All variants must agree on counts and meanings; differences are presentation.

| Question | What the existing record establishes | What it does not establish |
|---|---|---|
| How many issues? | Distinct published finding threads, not summed model reports. Category remains separate from severity. | All defects present in the change. |
| How useful? | Explicit human useful/not-useful votes override agent fix/skip assessments. Show which source rated and how many are unrated. | Consensus alone is not usefulness or correctness. |
| How many resolved? | Thread disposition. An agent response with `outcome: changed` and verification is a **fix report** and can be inspected. | Closing a thread is not proof of a code fix. A recorded report is not a new independent verification. |
| Simplification percentage? | Dense run estimates net lines saved by agreed proposals / added lines in the pinned revision. For duplicate proposals it uses the most conservative available estimate once. | Measured savings, complexity, time saved, or acceptance rate. |
| Model contribution? | Which model originally proposed a published finding, which findings were shared, original proposals and their outcomes. | Every model agreeing with a finding did not independently discover it. Shared discoveries cannot be added as unique totals. |
| Time? | Run wall-clock time; per-session working time where recorded. | Sum of parallel durations is not elapsed time. |
| Cost and tokens? | Recorded AI credits, explicitly partial or unavailable. | The current stored usage shape does not contain token counts. Credits cannot be converted into tokens. |
| Code and fix? | Pinned anchor/selected code or hunk; agent response and verification; original evidence. | A generated before/after patch must not be invented from prose or from unrelated current code. |

Missing evidence gets a compact "Not recorded" or "Not measured", not a zero
and not a fabricated percentage. Stale findings identify their reviewed
revision; their code is not silently presented as the current checkout.

## Evaluation before choosing

Use the same real run for all options, then exercise:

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

The experiments read the existing domain model; they do not rewrite reviews,
start agents, approve, resolve, rate, apply fixes, commit or push. Prototype
selection is panel-local. The current view remains available. After a design
is chosen, production implementation and any new measurements are separate
work, rather than promoting exploratory code wholesale.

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

## Trying the variants

Open the existing Self review canvas with `designPreview: true`, preserving its
`repoPath`, `reviewId`, base, scope and filters. This adds `variant=dense` to
the private panel URL. The floating **Design lab** bar switches among **Dense
run**, **Outcome brief**, **File workbench**, **Review scorecard** and **Current
view**.
Left/right arrows also switch layouts except inside inputs, code and selectors.
The URL retains the layout across a reload. Do not share the private canvas URL:
it contains the panel's access token.

Normal opens, without `designPreview`, keep the existing production view and do
not show the switcher. Each prototype exposes the same run selector, findings,
fix reports, simplification evidence, per-model attribution and coverage log.
In the workbench, narrow panes switch between list and detail instead of
squeezing both into unreadable columns.

Build normally with `npm run build`. The prototype source lives next to the
real Agent reviews screen in `src/web/review-design-prototype*.mts`; it is an
explicit experiment rather than a new review data model.

## What the real review taught us

The screenshots use the same completed run on `r139`, not fabricated ideal
data. It contains ten published findings and ten agent change reports, but no
human usefulness votes. A large "100%" without that attribution would disguise
agent self-assessment as an independent quality score. This is why C carries
the rating source next to the number, and A prefers `10/10 useful`.

The model comparison shows thirteen original proposals, with overlaps and an
unpublished group, rather than thirteen unique bugs. The useful distinction is
sole versus shared **discovery**; consensus votes are supporting evidence. Fix
reports attach to those discoveries, not to the identity of the implementer.
Two agreed Ponytail opportunities have no structured implementation links or
before/after measurements. "Impact not measured" is deliberate, not unfinished
arithmetic.

The designs were exercised at 1440, 900, 600 and 390 pixel viewports, with light
and dark desktop captures. The host's fixed-width file tree crowded out the
preview on small screens, so only the experimental view hides that tree below
760 pixels. B switches from two panes to list/detail; Back returns to the
findings. On the smallest panes, the switcher retains the current design and
previous/next arrows instead of overflowing with four labels.

Running, failed, no-findings, no-runs, missing-usage, mixed open/fixed, and human
vote overrides were also explored using clearly isolated response fixtures.
They do not change the saved review or run agents. The live layouts can switch
runs, filter by model or disposition, inspect saved code/fix reports, and open
coverage or verification only when requested.

**Recommendation to try first:** D, because it keeps the density of the earlier
page and still answers the whole checklist (usefulness, severity, resolution,
per-model contribution, time and cost) on one screen. A is the best candidate
for a calmer landing view: it answers "was this useful, and what next?" without
a dashboard. B is a stronger investigation mode; C is a useful retrospective
when choosing the reviewer mix. A possible eventual combination is D or A as the
landing view and B for inspection, rather than showing all hierarchies at once.
That is a hypothesis for the user's trial, not a selected production design.

Remaining product decisions are intentionally not implemented here: whether to
measure code reduction, how to verify a fix independently, and whether token
collection is supported by each transport. Those require changes to the domain
model and business logic, separately from choosing a layout.
