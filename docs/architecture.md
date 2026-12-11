# Architecture

Self-Review helps a developer decide whether a change is ready and what to do
next. Agents write, review, and fix code; the developer reads the evidence and
decides what matters. Every screen and module serves that decision, following
the principles below.

## Design principles

### What the canvas shows

- **Decision first.** Order a screen by the developer's questions: what needs
  attention, what the issue is, why to trust it, then how it was produced.
  Session mechanics, IDs, and coverage belong in a collapsed log, such as the
  Agent reviews **Review log**. [Agent reviews layout](review-designs.md) works
  this through for one screen.
- **Actionable.** Show a signal where it changes someone's next step, on the
  item it applies to. "Code changed since review" was true after nearly every
  run, including from the review's own fixes, so each finding carries the
  signal instead: **Recheck · rN** and **Original code changed**.
- **Once.** Each fact appears in one place on a screen. An expanded row adds
  what the row lacks, starting with the problem. Each concept has one name and
  one status: a fixed finding shows **Fixed**.
- **Separate axes.** Category, criticality, confidence, and merge priority
  answer different questions. Each gets its own label, and none stands in for
  another.
- **Evidence.** Show what the record establishes and who established it. A
  human vote is labeled apart from an agent's assessment, and a reported fix is
  a report, not verification. Missing evidence reads **Not recorded** or
  **Not measured**, in place of a zero or an invented percentage.
- **Stable place.** What a person acts on stays where it is. Re-renders keep
  the line or discussion being read at the same place on screen, not just the
  same scroll offset, and keep keyboard focus and selected text. Expanding a
  finding keeps its row at the same height on screen. A background update that
  leaves a screen's markup unchanged does not redraw it.
- **Plain controls.** Each label has one reading: its effect on the object
  beside it. **Resolve** resolves the discussion; clicking an expanded row
  collapses it.

### How the code is shaped

- **Findable.** An agent new to the code finds a task's owning module by name
  and runs one focused check for it; [Find the owner](#find-the-owner) lists
  them. A focused check runs only its own tests or scenario and writes tracked
  files only when asked. New names and UI text use
  [GLOSSARY.md](../GLOSSARY.md) terms.
- **Deep modules.** Put many decisions behind a small interface. A screen's
  view model is one call, such as `agentRunView(review, state, hasDraftReply)`,
  that returns everything the screen shows. A module earns its place when
  deleting it would spread its complexity across its callers; deepen an
  existing module before adding a shallow helper beside it.
- **Real seams.** Add a port when two adapters need it, such as the Copilot
  host session and a test's scripted host. Code with one implementation, such
  as the store and run files, stays a direct dependency, and tests give it a
  temporary directory.
- **Locality.** Keep a decision, its test, and its focused check together, so a
  change touches one module and one test file.
- **Interface tests.** Tests drive a module through its interface and assert
  what it observably does. A behavior-preserving refactor keeps every
  assertion, and import order, formatting, and private names stay free to
  change.
- **One source of truth.** Each fact has one owner: a type, a module, a
  fixture, or a check. Docs point to the owner and explain why, leaving the
  details to it.

## Layers

Self-Review keeps business logic and UX apart so either can change without the
other. Every change belongs to one of four layers; name the layer before you
edit.

Before changing approval, completion, delivery, or review-session lifecycle
behavior, read the corresponding [workflow](workflows/README.md). Those
documents distinguish stored states from screen labels and name each
transition's owner and guard.

| Layer | What it is | Where |
|---|---|---|
| **Domain model** | Types that describe exactly what is stored: `review.json` with its revisions, threads, messages, lessons, and agentic review runs. | [`types/review.d.ts`](../extensions/self-review/types/review.d.ts) |
| **Domain logic** | Behavior that reads and changes the domain model: review lifecycle, comment delivery, agentic review runs, persistence. Runs only in the Node provider. | [`src/lib/`](../extensions/self-review/src/lib/) |
| **View models** | Pure functions that turn the domain model and UI state into what one screen shows: counts, labels, grouping, order, what starts expanded. | `src/web/<screen>-view.mts` |
| **Rendering** | Turns a view model into HTML and wires events. | [`src/web/app.ts`](../extensions/self-review/src/web/app.ts), with focused renderers beside their view models, such as [`agent-run-models.mts`](../extensions/self-review/src/web/agent-run-models.mts). |

Dependencies point down the table: rendering reads view models, view models and
domain logic read the domain model. The browser never imports `src/lib/`.

## Domain model

- One definition, shared by the provider and the browser. The provider serves
  `review.json` unchanged as `review` from `/api/state`, so both sides read the
  same types. Import them from `types/review.d.ts`; the re-exports in
  `review-service.mts` and `agent-review.mts` exist only for older importers.
- Change it only in a business-logic change. Stored reviews outlive builds: a
  new field is optional, or the store migrates old files.
- Types do not validate input. Disk, HTTP, and SDK data still pass runtime
  guards before domain logic trusts them.

## View models

- One module per screen or panel, with one entry point that takes the domain
  model plus the UI state it needs and returns a plain object. It is a deep
  module: everything the screen decides sits behind that one call.
- Rendering reads view-model fields. Counts, status text, grouping, and default
  expansion are decided once, in the view model.
- Test a screen's behavior through its view model with domain-model fixtures.
  Keep HTML assertions for what only markup shows: escaping, attributes,
  accessibility.
- When two surfaces name the same [domain concept](../GLOSSARY.md), read the
  same domain value. If it needs formatting, share that formatter. Test the
  visible labels together with a case where picking the wrong value matters:
  a review run pinned to an older revision while the checkout advances.
- Many screens still compute their view inside `app.ts`. When you change one,
  move the decisions you touch into its view model.

## Changes

- A **UX change** edits view models, rendering, styles, and their tests, and
  reads only domain data that already exists.
- A **business-logic change** edits the domain model and domain logic, and a
  view model only to expose the new data.
- When a UX change needs data the domain model lacks, land the business-logic
  change first in its own commit, then the UX change.
- A refactor that moves code between layers without changing behavior is its
  own commit.

## Find the owner

Start with the task, then follow that module to its focused check:

| Task | Start at | Focused check |
|---|---|---|
| Change Agent reviews model rows or their filter | [`agent-run-view.mts`](../extensions/self-review/src/web/agent-run-view.mts) and [`agent-run-models.mts`](../extensions/self-review/src/web/agent-run-models.mts) | `npm run scenario -- --scenario=agent-reviews` from `docs/screenshots`; `npm test` builds before running [`agent-run-models.test.mts`](../extensions/self-review/test/agent-run-models.test.mts). |
| Change agentic review run lifecycle or host integration | [`agent-review.mts`](../extensions/self-review/src/lib/agent-review.mts), [`reviewer-tasks.mts`](../extensions/self-review/src/lib/reviewer-tasks.mts), and [`host-session.mts`](../extensions/self-review/src/lib/host-session.mts) | After `npm run build`, run `node --test .build/extensions/self-review/test/agent-review.test.mjs`. |
| Change approval or usefulness outcomes for a finding | [`finding-outcome.mts`](../extensions/self-review/src/lib/finding-outcome.mts) | After `npm run build`, run `node --test .build/extensions/self-review/test/finding-outcome.test.mjs`. |
| Change stored review data or lifecycle | [`types/review.d.ts`](../extensions/self-review/types/review.d.ts), then the owning module in [`src/lib/`](../extensions/self-review/src/lib/) | After `npm run build`, run `node --test .build/extensions/self-review/test/<module>.test.mjs` for the owning module. |
| Change a repository setting | [`settings.mts`](../extensions/self-review/src/lib/settings.mts), [`settings-api.mts`](../extensions/self-review/src/web/settings-api.mts), and [`contracts.mts`](../extensions/self-review/src/web/contracts.mts) | [`scope-settings.test.mts`](../extensions/self-review/test/scope-settings.test.mts) for storage/API behavior; [`scope-settings-ui.test.mts`](../extensions/self-review/test/scope-settings-ui.test.mts) for canvas behavior. |
| Change how inline Markdown is read, such as a finding title's code spans and links | [`markdown-inline.mts`](../extensions/self-review/src/web/markdown-inline.mts), shared by the renderer and view models | After `npm run build`, run [`scope-settings-ui.test.mts`](../extensions/self-review/test/scope-settings-ui.test.mts). |
| Change a Discussion's labels, grouping, delivery notices, expansion, or actions | [`thread-view.mts`](../extensions/self-review/src/web/thread-view.mts) | After `npm run build`, run [`thread-view.test.mts`](../extensions/self-review/test/thread-view.test.mts). |
| Change how background updates redraw the canvas or keep the reader's place | `render()`, `renderMain()`, and `loadState()` in [`app.ts`](../extensions/self-review/src/web/app.ts) | After `npm run build`, run `node --test .build/extensions/self-review/test/refresh-viewport.test.mjs` (needs Edge or Chrome). |
| Change how a comment being written keeps its place when a background update changes the diff or the header | `render()`, `pinComposers()`, `findLine()`, and `fileView()` in [`app.ts`](../extensions/self-review/src/web/app.ts) | After `npm run build`, run `node --test .build/extensions/self-review/test/refresh-editor.test.mjs` (needs Edge or Chrome). |

`npm run scenario -- --scenario=agent-reviews` builds the runtime, then runs only
the named screen's real-browser assertions in light and dark themes. It does not
write screenshots; add `--capture` to update the two tracked images. The scenario
and its screenshot capture use the same fixture and checks.
