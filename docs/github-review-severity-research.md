# How GitHub classifies and presents finding severity

Research for Self-Review's three signals (merge priority, criticality, confidence) and the
legacy-runs decision. **Primary sources only** (docs.github.com, github.blog, github/docs,
github/rest-api-description, github/codeql). All URLs accessed **2026-11-30**. Anything not
verifiable from a primary source is marked **Unverified**.

## Answer

- **GitHub has no single triple like ours.** It keeps three things in separate mechanisms:
  a severity label (what happens if real), a confidence/precision signal (is it real), and
  a gating threshold (does it block merge). That separation matches Self-Review's design.
- **Copilot code review's severity ≈ our Criticality.** Each PR comment gets `High`, `Medium`
  or `Low` ([docs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/request-a-code-review/use-code-review)).
  GitHub reserves the word **Critical** for CVSS-scored security severity (code scanning, Dependabot).
- **Confidence is not a badge in Copilot review.** It is implemented as vote-threshold suppression:
  findings with too few reviewer votes are dropped ([blog](https://github.blog/ai-and-ml/github-copilot/more-agents-fewer-blind-spots-inside-github-copilot-code-review/)).
  Code scanning exposes a separate `precision` field (very-high…low) that affects default display.
- **Severity is not voted.** As described in the blog's measurement section, a separate agent assigns
  severity from a rubric; votes feed only confidence. Our "median of agreeing votes" is a different design.
- **No "merge priority" label on Copilot comments.** Gating is review state (default `Comment`, optional
  approval) plus ruleset/check thresholds on severity (code scanning, Code Quality). Our merge priority
  has no direct per-comment GitHub equivalent.
- **Legacy decision: GitHub tolerates unrated findings (supports option a).** Copilot severity is
  nullable ("or null if unavailable"), and the insights docs say some comments "can lack a recorded
  severity", so breakdown counts need not sum to the total. No backfill action was found.
- **No evidence of a user-triggered "rate older findings" action that spends AI credits** (option b). The nearest analog is
  an automatic AI evaluation of each Copilot comment when the PR merges (addressed or not).
- **Re-rating on metadata change is undocumented.** Code scanning translates score to level "when
  displaying alerts"; Dependabot severity belongs to the advisory. Whether existing alerts re-rate is **Unverified**.
- **Filters exist at several layers:** repo setting `severity_filter` (leave out low / low+medium),
  `severity:` search qualifier in alert lists, and a "Most important" default sort for Dependabot.

## 1. Copilot code review

**Severity label.**
- "Copilot labels each comment with a severity level of "High," "Medium," or "Low" to help you
  prioritize the issues it finds based on their importance."
  ([Using Copilot code review](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/request-a-code-review/use-code-review),
  source: [use-code-review.md](https://github.com/github/docs/blob/main/content/copilot/how-tos/use-copilot-agents/use-code-review.md))
- Presentation: label in the **top-right corner of each comment**, categories `High`/`Medium`/`Low`.
  Introduced with grouped comments (one suggestion for all occurrences) to reduce noise. Changelog
  **2026-05-12** ["Copilot code review: Comment experience improvements"](https://github.blog/changelog/2026-05-12-copilot-code-review-comment-experience-improvements/).
  Applies to users in the new pull requests experience.
- REST: `copilot_code_review_severity` — "The Copilot code review severity of this comment, or null if
  unavailable" (enum low/medium/high/null); also `is_copilot_code_review` and
  `copilot_code_review_sources` (SKILL / MCP / CUSTOM_INSTRUCTIONS).
  [OpenAPI, `pull-request-review-comment`, ~L135402-135440](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.yaml).
  The docs say the API includes severity "when one is available".

**How severity is produced (official engineering blog, 2026-11-30).**
[More agents, fewer blind spots](https://github.blog/ai-and-ml/github-copilot/more-agents-fewer-blind-spots-inside-github-copilot-code-review/):
- Multiple independent reviewers (possibly different model providers) are merged by **voting**
  (dedupe, count reviewers per finding; "Findings with fewer votes than a set threshold are
  suppressed, on the assumption that fewer votes signals lower confidence") or **agentic aggregation**
  (an agent reconciles disagreements and filters out low-severity nits; costlier, higher quality).
- Tiers: Lite = 4× GPT-5.6 Luna + voting; Balanced = 3× GPT-6.1 Sol + aggregation; Max = 8 reviewers
  across providers + aggregation.
- Severity is labeled by a **separate agent with a rubric** (blog's eval names: critical = "a concrete
  problem that should be fixed before merging"; moderate = "affects behavior but is unlikely to cause
  serious harm"; low = "a minor improvement that can safely be deferred"). The product shows
  High/Medium/Low. Note the "critical" rubric is essentially a merge-gate statement.
- Reported mix per review: Lite 1.24 findings (0.58 high / 0.47 medium / 0.18 low); Balanced 1.14
  (0.41/0.65/0.08); Max 2.01 (0.75/1.09/0.17).

**Confidence / suppression.** Confidence is applied as a threshold, not shown as a label (blog above).
The exact UI string "comments suppressed due to low confidence" and a collapsed "suppressed comments"
section were seen only in third-party repos: **Unverified** from a primary source.

**Categories.** Insights docs list comment categories (examples: Bug, Documentation, Security,
Concurrency, Performance; `custom` = repo guideline feedback, `other` = no predefined fit):
[Repository insights metrics](https://docs.github.com/en/copilot/reference/copilot-usage-metrics/repository-insights-metrics),
changelog **2026-11-17** [Track Copilot code review outcomes](https://github.blog/changelog/2026-11-17-track-copilot-code-review-outcomes-in-repository-insights).

**Review state vs. severity.** Default review type is "Comment" (does not count toward required
approvals). Every review carries an "approval assessment" in the overview; it only counts toward merge
requirements if approvals are enabled (off by default). Changelog **2026-10-28**
[Merge with confidence with Max and approvals](https://github.blog/changelog/2026-10-28-copilot-code-review-merge-with-confidence-with-max-and-approvals).

**Nitpicks / custom instructions.** The concept page, the customization tutorial and the usage docs
contain no "nitpick" label or severity guidance
([concept](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review),
[tutorial](https://docs.github.com/en/copilot/tutorials/customize-code-review)). "Low-severity nits" are
mentioned only as something the aggregation agent filters (blog). Changelog **2026-03-05**
[agentic architecture](https://github.blog/changelog/2026-03-05-copilot-code-review-now-runs-on-an-agentic-architecture/)
frames this as "lower noise, higher signal". A "nitpick" label in the UI is **Unverified / not found**.

## 2. Code scanning / CodeQL

**Two severity scales.** "All code scanning alerts have a level of Error, Warning, or Note. Each security
alert found using CodeQL also has a security severity level of Critical, High, Medium, or Low. When an
alert has a security severity level, code scanning displays and uses this level in preference to the
severity." ([About code scanning alerts](https://docs.github.com/en/code-security/concepts/code-scanning/code-scanning-alerts)).

**How security severity is derived.** (same page; steps 1-4)
1. Find CVEs tagged with the query's CWE(s); 2. take the **75th percentile CVSS score**; 3. that is the
query's `security-severity`; 4. "When displaying alerts found by the query, translate the numerical
scores to Critical, High, Medium, or Low using the CVSS definitions."
The CodeQL style guide says maintainers add `@security-severity` and "There is a documented internal
process for generating these values"
([query-metadata-style-guide.md L128, L190](https://github.com/github/codeql/blob/main/docs/query-metadata-style-guide.md)).

**SARIF mapping** ([SARIF support](https://docs.github.com/en/code-security/reference/code-scanning/sarif-files/sarif-support)):
- `properties.security-severity` (string score): >9.0 critical; 7.0-8.9 high; 4.0-6.9 medium;
  0.1-3.9 low; 0.0 or out of range = none.
- `defaultConfiguration.level` = note | warning | error (default warning), overridable per result.
- `properties.problem.severity` = error | warning | recommendation (non-security queries).
- Upload cap: 25,000 results/run; "Only the top 5,000 results will be included, prioritized by severity".

**Precision.** `properties.precision` = very-high | high | medium | low: "how often the results indicated by
this rule are true"; "orders results by precision ... so that the results with the highest level, and
highest precision are shown first". Together with severity it "determines whether the results are
displayed by default" (same SARIF page; also [CodeQL metadata docs](https://codeql.github.com/docs/writing-codeql-queries/metadata-for-codeql-queries/)).
The CodeQL style guide defines precision as the proportion of true positives "while also considering
their context and relevance" and `problem.severity` as "the likelihood that an alert ... causes an
actual problem" (error/warning/recommendation) ([L119-L127](https://github.com/github/codeql/blob/main/docs/query-metadata-style-guide.md)).
`security-extended` = default suite plus "queries with slightly lower precision and severity"
([query suites](https://github.com/github/docs/blob/main/content/code-security/concepts/code-scanning/codeql/codeql-query-suites.md)).
The exact precision cut-off of the default suite: **Unverified** (selector file not located).

**Check-run failure.** "If the code scanning results check finds any problems with a severity of `error`,
`critical`, or `high`, the check fails ... lower severities are treated as warnings or notes and the check
succeeds"; overridable in repository settings
([Triage alerts in pull requests](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-code-scanning-alerts/triage-alerts-in-pull-requests)).
The check "may be a required check" via branch protection ([About alerts](https://docs.github.com/en/code-security/concepts/code-scanning/code-scanning-alerts)).

**Rulesets.** "Require code scanning results" takes a tool plus two thresholds
([Set merge protection](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/set-code-scanning-merge-protection),
reusable [rulesets-require-code-scanning-results.md](https://github.com/github/docs/blob/main/data/reusables/repositories/rulesets-require-code-scanning-results.md)):
- Alerts: None / Errors / Errors and Warnings / All.
- Security alerts: None / Critical / High or higher / Medium or higher / All.
- REST: `alerts_threshold` (none|errors|errors_and_warnings|all), `security_alerts_threshold`
  (none|critical|high_or_higher|medium_or_higher|all)
  ([OpenAPI ~L123147-123167](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.yaml)).
- Severity thresholds are **config on the gate**, independent of the label shown on the alert.

**Related: GitHub Code Quality** (closest GitHub analog to a PR review with a merge gate). Findings carry
**Error / Warning / Note**: "Error: high-severity issue likely to cause bugs, failures, or major
maintainability risks; Warning: moderate-severity ...; Note: low-severity issue, minor improvement"
([metrics-and-ratings](https://docs.github.com/en/code-security/reference/code-quality/metrics-and-ratings)).
"Severity is determined by the rule that detected the issue." On PRs: "Severity reflects the expected impact
of a rule across typical code. ... you'd start with the Error, then the Warning, and treat the Note as
optional polish"; a ruleset threshold ("Errors", "Warnings and higher", "Notes and higher") can block
merge, shown as "Merging is blocked: Code quality findings were detected."
([tutorial](https://docs.github.com/en/code-security/tutorials/improve-code-quality/catch-issues-before-merge),
[thresholds](https://docs.github.com/en/code-security/how-tos/maintain-quality-code/set-pr-thresholds)).
Dismissing with a reason lets you merge; the finding stays in the backlog.

## 3. Copilot Autofix

- Autofix has **no severity or confidence field of its own**. It attaches to the alert: "alerts are
  displayed in pull requests as normal ... any results are published as comments on relevant alerts"
  ([Triage alerts in PRs, "Working with Copilot Autofix suggestions"](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-code-scanning-alerts/triage-alerts-in-pull-requests)).
  The alert's severity is the only severity shown.
- Confidence is a **hidden gate**: "Suggestions that fail internal testing are not displayed to users.
  Fix generation is only shown when the system has sufficient confidence in the suggestion's quality."
  ([Responsible use](https://docs.github.com/en/code-security/responsible-use/security-and-quality-ai-features))
- Coverage notes shown on the alert: unsupported query, or a "try pushing another commit" note when
  generation fails. Autofix works on a subset of CodeQL queries and is "best-effort"
  ([Autofix concept](https://docs.github.com/en/code-security/concepts/code-scanning/autofix-for-code-scanning)).

## 4. Dependabot alerts

- Severity levels (Advisory Database): Low, Medium/Moderate, High, Critical, "defined in the Common
  Vulnerability Scoring System (CVSS), Section 5"; both CVSS 3.1 and 4.0 supported
  ([GitHub Advisory Database](https://docs.github.com/en/code-security/concepts/vulnerability-reporting-and-management/github-advisory-database)).
- Naming differs by surface: UI/email header `X-GitHub-Severity` = low/moderate/high/critical
  ([email headers source](https://github.com/github/docs/blob/main/content/subscriptions-and-notifications/reference/email-notification-headers.md));
  REST `security_advisory.severity` = low/medium/high/critical, `readOnly`, plus `cvss` and
  `cvss_severities` ([OpenAPI ~L110090-110160](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.yaml)).
- Source: advisory curated by GitHub's security curation team; community pull requests to
  github/advisory-database can change "the severity level" once reviewed (same Advisory DB page).
- Severity is one of several signals: docs say to use it "alongside ... EPSS scores, dependency scope, and
  dependency relationship" and, optionally, reachability
  ([Dependabot alerts](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-alerts)).

## 5. Backfill and re-rating

- **Copilot review:** severity is nullable (REST) and "when one is available" (docs). Insights: "Some
  comments can lack a recorded severity or review effort, so breakdown counts need not equal the overall
  total." ([Repository insights metrics](https://docs.github.com/en/copilot/reference/copilot-usage-metrics/repository-insights-metrics)).
  So unrated comments are **left unrated and excluded from breakdowns**. No backfill documented.
  Whether older comments were ever retroactively labeled: **Unverified**.
- **Code scanning:** `rule.severity` and `rule.security_severity_level` are both `nullable: true`
  (severity enum includes `none`) ([OpenAPI `code-scanning-alert-rule`, ~L129285-129312](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.yaml)).
  Level is computed from the numeric score "when displaying alerts" (see Topic 2). Alerts are matched
  across runs by `partialFingerprints` (SARIF page). Whether existing alerts are re-rated when a query's
  `security-severity` changes: **Unverified** (no primary statement found).
- **Dependabot:** severity is a property of the advisory (`readOnly`), and advisories change over time
  (`sort:updated-desc`, `is:withdrawn`, `updated:` filters in
  [Browsing the Advisory Database](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/fix-reported-vulnerabilities/browse-advisory-database);
  EPSS "synchronization" is daily). The alert docs say results "can change as your code or the advisory
  changes" ([View alerts](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-dependabot-alerts/view-dependabot-alerts)).
  That implies a live read of advisory severity, but an explicit statement is **Unverified**.
- **Closest analog to rating after the fact:** (1) on merge, "an AI model evaluates each published Copilot
  code review comment to judge whether the issue it raised was addressed" (insights doc above) — automatic,
  not user-triggered, and about outcome, not severity; (2) Code Quality runs an AI scan on recently merged
  files ("Recent suggestions") ([docs](https://docs.github.com/en/code-security/how-tos/maintain-quality-code/fix-findings-in-recent-merges)).
  Whether those AI suggestions carry a severity label: **Unverified**.
- **No user-initiated retro-rating action that spends AI credits** was found anywhere in the docs or changelog searched.

## 6. Ordering and filtering

- **Copilot review:** repo setting `severity_filter`: "Which review comment severities Copilot code review
  leaves out. `no_filter` keeps every comment, `low` leaves out low-severity comments, and `low_and_medium`
  leaves out low- and medium-severity comments"; "Can only be set when the severity filter is available
  for the repository" ([REST: Copilot code review](https://docs.github.com/en/rest/copilot/copilot-code-review)).
  A UI setting, release date and changelog for it: **Unverified**. Default ordering of comments by
  severity in the PR: **Unverified**. Insights break down address rate by severity.
- **Code scanning alert list:** default view is the default branch; example default filter `is:open
  branch:main`; `severity:` qualifier; multiple filters are ANDed
  ([Assessing alerts](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-code-scanning-alerts/assess-alerts)).
  Within a run, results are shown highest level and precision first (SARIF page). Default sort of the
  alert list: **Unverified**.
- **Dependabot:** "By default, alerts are sorted by **Most important**", based on "potential impact,
  actionability, and relevance" using signals "like CVSS score, dependency scope, and whether vulnerable
  function calls are detected" ([View alerts](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-dependabot-alerts/view-dependabot-alerts)).
- **Security overview:** `severity:critical,high` (comma = OR) ([filtering](https://docs.github.com/en/code-security/how-tos/manage-security-alerts/remediate-alerts-at-scale/filtering-alerts-in-security-overview)).
- **Code Quality:** `is:open category:reliability severity:error`; org dashboard can group by Severity
  ([fix backlog](https://docs.github.com/en/code-security/how-tos/maintain-quality-code/fix-backlog-findings)).

## Implications for Self-Review

1. **Keep the three signals separate.** GitHub does too: label (severity), confidence (vote threshold /
   precision), gate (ruleset thresholds / review state). Do not fold merge priority into criticality.
   Caveat: GitHub's own Copilot rubric ("critical = should be fixed before merging") blurs severity and
   gating; our merge priority exists precisely to avoid that.
2. **Naming/scale.** Critical/High/Medium/Low is the CVSS-style scale GitHub uses for security severity
   and Dependabot. Copilot review tops out at "High", and Code Quality uses Error/Warning/Note. Our
   "Critical = data loss, security, corruption" aligns with the CVSS-style meaning; keep that definition
   visible in the UI so it is not read as a merge gate.
3. **Voting for severity is our choice, not GitHub's.** GitHub votes only for confidence and uses a rubric
   agent for severity. The median-of-agreeing-votes rule is defensible, but consider recording the vote
   spread so low-agreement ratings can be flagged.
4. **Legacy runs: choose (a).** GitHub's pattern is nullable severity, an unrated state, and breakdowns
   that exclude unrated items with an acknowledged mismatch. Recommended: hide the badge, show one
   "Not rated" note per run, and never default missing values to `Low`. Show "N unrated" beside any
   criticality summary or filter, and exclude unrated findings from criticality-based sorting/gating.
5. **If (b) is offered, treat it as opt-in with provenance.** GitHub has no analog. If built, label the
   result "rated after the fact" (different evidence than in-run votes), show a cost estimate first, and
   keep the original unrated state recoverable.
6. **Add a display filter, not deletion.** GitHub's `severity_filter` leaves out low (or low+medium)
   comments. An equivalent filter ("hide Low", "hide Low+Medium") plus a `severity:`-style query fits
   our canvas; suppressed items should stay countable.
7. **Confidence stays hidden-by-default.** GitHub uses confidence to suppress (low votes, failed Autofix
   internal testing), not to decorate. Consider showing it only as a secondary indicator or tooltip.
8. **Open evidence gaps** to avoid claiming in docs/UI copy: UI wording for suppressed Copilot comments,
   default ordering of Copilot comments, re-rating behavior of existing alerts, and whether Code Quality AI
   suggestions carry severity.
