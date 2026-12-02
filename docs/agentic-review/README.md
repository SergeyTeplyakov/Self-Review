# Inside an agentic review

A static, interactive explanation of the default **review sub-session** flow.
It is a **simulation**, not a review launcher: every finding, vote, and outcome
is invented. There are no app credentials, stored reviews, real session IDs,
network services, analytics, fonts, or CDN dependencies.

Use **Play / Pause**, **Next / Previous**, or the step labels. Select any diagram
node to inspect its role, input, output, and trust boundary. Switch paths to
explore a verified Stop or a failed reviewer. After publication, change the
after-review policy and try independent usefulness votes on the sample findings.
Restart clears sample ratings; the chosen policy remains selected. All state
is in memory and a reload resets it.

The diagram separates:

- The root’s coordination from three independent, parallel reviewers.
- Original proposals from later votes by the **same** reviewers.
- Conservatively grouped proposals from unanimously published findings.
- Publication from fix / skip / ask triage, fix authorization, and usefulness.
- A Stop request from **verified** shutdown; failure from a clean review.

The example models (`mai-code-2`, `gpt-6.2-sol`, `gpt-6.2-astra`) are configurable
examples, not requirements. For brevity, the interactive map focuses on normal
findings, not the optional Ponytail overview or the alternate background-worker
transport; the page explains that boundary.

## Build from the repository root

Use the repository’s existing TypeScript and Playwright dependencies
(`npm ci` only if those dependencies are not installed). Node **22.12+** works;
no Node type stripping is used.

```powershell
node node_modules\typescript\bin\tsc -p docs\agentic-review\tsconfig.json
node node_modules\typescript\bin\tsc -p docs\agentic-review\tsconfig.tools.json
```

The first command strictly checks handwritten `src\demo.ts` and emits the
committed browser ESM asset `demo.js`. The second strictly checks and compiles
the preview and browser-verification tools into the ignored local `.tools\`
directory. Neither command touches the provider’s `dist\`, the shared `.build\`,
or the root project configuration. Do not hand-edit `demo.js`.

## Preview and verify

```powershell
node docs\agentic-review\.tools\serve.mjs
```

Open the printed loopback URL. Stop with **Ctrl+C**. An HTTP server is required
for browser ESM; do not double-click `index.html` via `file://`. Once served, the
page makes no remote requests and works without an internet connection.

```powershell
node docs\agentic-review\.tools\verify.mjs
```

Verification starts and stops its own loopback server and headless browser.
On Windows it uses installed Edge; on other platforms it uses Playwright’s
installed Chromium. Set `MR_BROWSER_CHANNEL=chrome` (or another installed
Playwright channel) if necessary. No browser or dependency is downloaded by
the verification script. Screenshots are saved in ignored `.artifacts\`.

Checks cover parallel review, grouping, authorship versus votes, unanimous
publication, all policies, usefulness overrides, stop verification, failure,
keyboard activation and focus, playback, reduced motion, narrow layouts, a
no-JavaScript fallback, and absence of external requests. They use the real
generated browser assets, including loading from a hosting subpath.

## Publish when authorized

The complete website consists of just these files:

```text
index.html
styles.css
demo.js
```

Copy them together into any static host directory. All asset URLs are relative,
so a GitHub Pages project subpath works. If the repository’s Pages source is
`docs`, this guide lives under `/agentic-review/`. No host configuration,
bundling, token, or backend is required. Publishing this directory is a separate
user decision; building and testing it does **not** publish anything.

The page respects system light/dark mode and reduced-motion preferences.
Playback never starts automatically, controls use native keyboard behavior,
step updates are announced, and the written flow is readable without JavaScript.

## Maintaining accuracy

This is a presentation-only guide, not provider or stored-review domain logic.
Its illustrative model must not become an alternate implementation of the
review protocol. Verify factual changes against:

- [`architecture.md`](../architecture.md): stored domain model and UI separation.
- [Repository README](../../README.md), especially **Review sub-sessions** and
  **After the review**.
- [`agent-review.mts`](../../extensions/self-review/src/lib/agent-review.mts):
  `rootSteps`, `buildReviewerBrief`, `buildConsensusBrief`, `report`, `finalize`,
  `stop`, and `acknowledgeStop`.
- [`review.d.ts`](../../extensions/self-review/types/review.d.ts):
  original `candidates` / `contributions`, final `ConsensusVote`, `ConsensusGroup`,
  `FindingMetadata`, and `AgentReviewRun`.

The guide deliberately shows triage after publication as a decision explanation;
in the sub-session protocol the consensus child **records** triage before the
root finalizes, and the provider then **applies** the selected delivery policy.
User usefulness votes change assessment only, not publication or fix approval.
