# Architecture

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
| Change stored review data or lifecycle | [`types/review.d.ts`](../extensions/self-review/types/review.d.ts), then the owning module in [`src/lib/`](../extensions/self-review/src/lib/) | After `npm run build`, run `node --test .build/extensions/self-review/test/<module>.test.mjs` for the owning module. |
| Change a repository setting | [`settings.mts`](../extensions/self-review/src/lib/settings.mts), [`settings-api.mts`](../extensions/self-review/src/web/settings-api.mts), and [`contracts.mts`](../extensions/self-review/src/web/contracts.mts) | [`scope-settings.test.mts`](../extensions/self-review/test/scope-settings.test.mts) for storage/API behavior; [`scope-settings-ui.test.mts`](../extensions/self-review/test/scope-settings-ui.test.mts) for canvas behavior. |

`npm run scenario -- --scenario=agent-reviews` builds the runtime, then runs only
the named screen's real-browser assertions in light and dark themes. It does not
write screenshots; add `--capture` to update the two tracked images. The scenario
and its screenshot capture use the same fixture and checks.
