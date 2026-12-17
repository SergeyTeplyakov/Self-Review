# Self-Review

A human-led diff and review canvas for the GitHub Copilot app. Inspect local changes in a rich diff view, then steer your agent with inline feedback to fine-tune the implementation.

```bash
copilot plugin marketplace add SergeyTeplyakov/Self-Review
copilot plugin install self-review-canvas@self-review-canvas
```

In the Copilot app, [install Self-Review](https://github.com/copilot/app/launch?open=ghapp%3A%2F%2Fplugins%2Finstall%3Fsource%3Dself-review-canvas%2540self-review-canvas%26marketplace%3DSergeyTeplyakov%252FSelf-Review). It asks you to confirm adding the `SergeyTeplyakov/Self-Review` marketplace and installing `self-review-canvas@self-review-canvas`, then opens the install form pre-filled. Click Install to finish.

Or do it by hand: **Customize → + Add → Marketplace** with `SergeyTeplyakov/Self-Review`, then **+ Add → Plugin** with `self-review-canvas@self-review-canvas`.

Start a new session in a repository with some changes and try a read-only review:

```text
Open my changes against origin/main in the self-review canvas. Don't change anything until I comment.
```

You get a PR-style review of your local changes. Select a line, write a comment, click **Comment**, and the agent picks it up in the same conversation, fixes it or answers, and replies in the thread. Prefer to read everything first? Switch the repository to batch delivery and submit all your comments at once, like a PR review.

To review only what you haven't committed yet, ask for your pending changes or choose **Uncommitted changes** from the **All changes** dropdown under **Files**.

The file tree root uses the repository name from `origin`, not a generated worktree-folder name. For local-only repositories, each checkout uses its own folder name unless a common `core.worktree` identifies the main checkout; bare repositories use the bare repository folder name. Hover over the root to see the full checkout path and review scope; the root folder view uses the same repository label.

## Why

Agents write code faster than you can read it. Reviewing in chat is awkward: you paste file names and line numbers, describe which `if` you mean, and lose track of what was already addressed. PR tools have the right shape for this, but they only kick in after you push, and their comments go to people, not to the agent that wrote the code.

Self-Review brings a rich diff view and the PR review loop to your working tree. Read whole files with changes inline, use syntax highlighting to follow the code, and review Markdown without losing its source markers. Compare a whole branch or focus on pending edits. You read the changes and decide what matters.

Use it while the implementation is taking shape, not just for a final check. Select a line or block and ask your agent to use an existing helper, preserve a behavior, simplify an approach, or adjust the design. Each comment carries the exact file, side, line range, and surrounding hunk. The agent makes the edits or answers, replies in the thread, and the diff refreshes so you can keep steering. Send feedback immediately or collect it into a batch. Nothing is pushed, published, or committed unless you ask for it.

The agent can turn settled feedback into reusable guidelines so you don't have to make the same comment twice. Review and save the proposals yourself, or enable automatic saving for the repository.

## What it looks like

Threads sit next to the code they're about. The agent replies with what it changed, how it verified it, and any reusable guideline it learned from your feedback. The top bar shows when the agent is still working.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/conversation-dark.png">
  <img alt="A file diff with two inline threads: one where Copilot changed the code, verified it, and saved a guideline, and one Copilot is still working on." src="docs/images/conversation-light.png">
</picture>

Select lines on either side of the diff to start a thread.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/comment-dark.png">
  <img alt="An inline comment composer with a removable pasted image thumbnail and shortcuts for commands, sending, canceling, and Windows dictation." src="docs/images/comment-light.png">
</picture>

The overview has the PR-style description the agent drafted, the overall discussion, and every thread with its delivery state. Revision snapshots still anchor threads and agent reviews but are not listed on the overview.

When the diff is empty, **Overview** hides earlier descriptions, closed discussions, idle sidebar counts, and the blank discussion form. Active discussions, unsent comments and attachments, and delivery problems stay accessible. A description written for the empty revision appears as **Saved overview**. Earlier content returns when the diff has files again. Filtering the file tree to zero matches does not change the Overview.

A fixed-height footer shows when the review and Overview are loading or refreshing without moving the file tree, Overview, or controls. The last loaded review stays visible while updates arrive. Errors remain in the footer with **Retry**, without discarding your navigation or comment drafts. A missing description means no draft has been saved, not that generation is underway: ask Copilot in the Overview discussion to write one. Descriptions based on an earlier diff are explicitly labeled until the agent updates them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="The overview: a drafted description, an overall discussion thread, active threads with their delivery states, and a closed outdated thread." src="docs/images/overview-light.png">
</picture>

Use **Filter** beside **All changes** to find files by name, path, discussion, change type or folder. Try `CCT` for `CamelCasedThing.ts`, `src/**/*.ts` for TypeScript under `src`, or `*.ts, !*.test.ts` to leave out tests. The tree updates as you type. Press **Enter** to close the filter or **Clear filters** to reset it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/file-filter-dark.png">
  <img alt="Filter files by a path pattern, discussion status, change type or folder in the sidebar." src="docs/images/file-filter-light.png">
</picture>

The dropdown also lets you narrow the tree to files touched by a **branch commit** or changed **Since last review**. Commit filters follow Git-detected renames and show the current file name, or the name in the comparison base if the file was deleted. A review revision can include uncommitted work: if an agent reviewed `retry.ts` at `r2` and you then edited `config.ts`, **Since last review** at `r3` shows just `config.ts`, even if neither file is committed. **Clear filters** keeps your history selection. Choose the current scope again to reset it. These filters leave the current diff, discussions and agent input alone.

Switching from **All changes** to **Uncommitted changes** is different: each scope is its own review with its own threads.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pending-dark.png">
  <img alt="Uncommitted changes is selected and only the two uncommitted files are listed." src="docs/images/pending-light.png">
</picture>

**Auto-save learned rules** is on by default. Type `/learn` to apply feedback to the current change, then save a reusable rule. The thread shows the generalization and the verified file path. Choose **Save manually** to review rules before writing them. This setting affects the rule, not the fix. Existing opt-outs stay off.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
  <img alt="First-use notice: auto-save is on. Keep auto-save on, save manually, or dismiss the notice." src="docs/images/banner-light.png">
</picture>

**Configure** in the top bar changes the choice any time, along with how your comments reach the agent: send each one as you post it, batch them into a review, or ask for each review. Both settings are stored on your machine and never committed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/configure-dark.png">
  <img alt="Review settings: guideline auto-save, three delivery choices, and a concurrent-comments selector set to 4 (default)." src="docs/images/configure-light.png">
</picture>

In batch mode, **Add to review** keeps a comment as a draft the agent can't see yet. Work your way through the diff, send or discard any single draft, then click **Submit review** to hand them all over in one message. The agent works through them in one pass and replies in each thread.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/batch-dark.png">
  <img alt="Batch delivery: two draft comments with Send now and Discard links, a third comment being written with Send now and Add to review buttons, and Submit review (2) in the top bar." src="docs/images/batch-light.png">
</picture>

Guidelines learned from your comments are collected in one place, with their status (proposed, saved, or declined) and where each one went.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lessons-dark.png">
  <img alt="Lessons learned: two saved repository guidelines and one proposed personal guideline, with the file each saved one went to." src="docs/images/lessons-light.png">
</picture>

While an agentic review runs, **Run agentic review** reads **Agentic review running**. Click it to see what each model is doing: reviewing, reported and waiting for consensus, failed with its error, or completed with its count.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-activity-dark.png">
  <img alt="Agentic review activity: one of three reviewers has a report ready with three findings awaiting consensus. The other two are still reviewing. The Agent reviews page behind the panel shows the same statuses." src="docs/images/agent-activity-light.png">
</picture>

After review and consensus, **Agent reviews** follows the remaining fix work: **Fixes queued**, **Fixes in progress**, or **Needs attention**, and **Completed** only when no active findings remain. Each model row shows how many findings it proposed, how many were published, and how many it only voted to publish. Click the model to see its published findings and coauthors, or expand **vote-only** and choose a finding proposed by others. Shared findings count once in the run total; separate Ponytail opportunities do not count as findings. These counts describe contributions, not model quality. Expand a finding's **Evidence & attribution** for the individual votes.

**Duration** is wall-clock time for the whole run. **Report** measures time from the run request to a model's initial report, including waits; **Work** appears only for measured sub-session work. AI credits are reported for the named reviewer or coordinator and totaled for the run, excluding the surrounding conversation and fixes. Incomplete billing is labeled partial; **Cost unavailable** and unknown counts or times are not measured zeroes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-reviews-dark.png">
  <img alt="Agent reviews with fixes in progress: findings by merge priority, simplification estimate, AI credits and duration above a per-model table, then findings with one expanded to its problem, reviewed code and reported fix." src="docs/images/agent-reviews-light.png">
</picture>

Changed images get a visual diff. Compare **Before** and **After** side by side, swipe a divider across them, or fade one over the other; each side lists its dimensions and size. In the file tree, file headers and review history, `A`, `M` and `D` still identify the change. Binary files show `binary` rather than a zero line count, and added or deleted empty text files show `empty file`. Folder and revision totals count text lines only.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/image-diff-dark.png">
  <img alt="A modified PNG in Swipe mode: the Before chart's blue bars are left of the divider and the After chart's green bars are right of it, with 2-up, Swipe, and Onion skin buttons above and each side's dimensions and size below." src="docs/images/image-diff-light.png">
</picture>

## How it works

For state machines and transition guards, use the [workflow reference](docs/workflows/README.md):
[agentic findings](docs/workflows/agentic-findings.md), [review runs and child sessions](docs/workflows/agentic-review.md),
and [comment delivery](docs/comment-processing.md).

- **Opening a review.** In a Git checkout, the canvas shows the session's checkout and keeps the panel's last scope and filters if they belong to that checkout. With no session directory, or in a folder outside Git, the panel can reopen its last saved review. If Git cannot inspect the checkout, the canvas reports the error instead of showing another repository. Name a review or pass `repoPath` to open a different repository explicitly.
- **Scope.** **All changes**, the default, compares your working tree, including staged, unstaged, and untracked files, against the merge base with a base ref (`origin/HEAD`, `main`, or `master` by default), so it covers a whole branch or PR. **Uncommitted changes** (`pending`) compares the working tree with `HEAD` and needs no comparison base. When switching to All changes, a base is inferred or must be supplied explicitly. Each scope keeps its own threads. To narrow the actual review, include or exclude paths when opening it.
- **File tree.** The dropdown under **Files** lists branch commits touching current review paths, newest first. **Since last review** compares current file diffs to the last completed agent review in this scope, not the last refresh. Staging an unchanged text file or a verifiably identical image doesn't count as an edit. Files no longer in the diff aren't listed. Binary changes without comparable content IDs are retained, including deletions when the comparison base changes. Select the current scope again to remove a history filter. **Filter** further narrows the tree with case-insensitive text, CamelCase initials, or comma-separated patterns (`*` and `?` within a name, `**` across folders, `!` to exclude). Filters are local to the tree: opening a folder still shows its full current diff. Selecting a commit does not open a historical single-commit review. Those legacy reviews remain on disk with their notes but cannot be opened, refreshed or commented on.
- **Review controls.** **Settings** and **Run agentic review** are in the header; the revision summary sits beside the branch and base. The bottom status bar shows the running extension version and build date on the left; hover over or focus it to see the build ID. Refresh progress or errors appear on the right. The version comes from the serving extension's own distribution, not the repository being reviewed, and the date is when that distribution's build ID last changed. Delivery and auto-save preferences are in **Settings**; an **Ask**-mode review that has chosen its delivery also shows **Change delivery** in the status bar. Draft counts and **Submit review** appear in the header only while comments are waiting to be sent.
- **Comments.** Start a thread on the overview, a file, a change, or a line range on either side of the diff. Selecting a file shows the whole file with changes inline; selecting a folder shows only the diffs under it. An empty reply box stays one line high until you click it, then expands; drag its corner to resize it vertically before or after clicking.
- **File locations.** Hover over a file in the tree, or use the folder button in its file header, to show the local file in your file manager: **Reveal in File Explorer** on Windows selects it in Explorer, **Reveal in Finder** on macOS, and **Open containing folder** on Linux opens its folder. A deleted file opens its nearest folder that still exists instead. Only paths inside the reviewed checkout are opened, and the file itself is never launched.
- **Highlighting.** The canvas highlights code locally on both sides of a diff, including TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`), JavaScript, C/C++, C#, Java, Go, Rust, Python, Ruby, PHP, PowerShell, shell scripts, SQL, and CSS. Markdown fences use the same highlighting when you specify a language. Headings, emphasis, inline code, links, lists, quotes, and tables are styled without hiding source markers such as `**`, `#`, and `[text](url)`.
- **Diff details.** Final-newline notes identify the affected side, file modes are shown explicitly, and file-to-symlink replacements keep both sides together. Untracked files are fingerprinted from their bytes, including binary and oversized files that cannot be displayed.
- **Image diffs.** Select a changed PNG, JPEG, GIF, WebP, or SVG in the tree, or expand its folder, to see **Before** and **After** side by side (**2-up**), each labeled with its pixel dimensions and file size. When both sides load and differ, two more modes appear: **Swipe** lays After over Before and reveals Before left of a divider you drag (or move with the arrow keys), and **Onion skin** fades After over Before with a slider. Both layers start at the top-left corner of a stage sized to the larger image, so pixels at the same position line up. The canvas keeps each file's mode until you switch reviews. Additions (including untracked files) and deletions show only the side that exists. A pure rename or mode-only change shows the unchanged image on both sides. An SVG is shown as an image from a `data:` URL, never as live markup, so its scripts and external references don't run; its text diff stays below the preview. Previews follow the file's bytes, not how Git diffs it: an image Git treats as text, such as a JPEG with a long leading comment, still previews, while text with an image name, such as a Git LFS pointer, keeps its text diff. Each preview is local, limited to 2 MB, loaded as it scrolls near view, and tied to the selected revision: **Before** is from HEAD in Uncommitted changes or from the comparison base in All changes. A side that is unsupported, unreadable, too large, or changed since the revision says so; a binary file whose previews all fail falls back to "Binary file not shown." If an unstaged image has changed again, refresh rather than comparing against the wrong bytes. A review created by an earlier version gains previews at its next refresh, which records a new revision. Use **Comment on file** to discuss an image.
  If the canvas loses contact with the provider while loading an image, it retries interrupted previews when it reconnects, even if the revision hasn't changed. If it stays disconnected, reopen the canvas. When the two sides fail for different reasons, each reason is labeled **Before** or **After**.
- **Unsent line comments.** Switch files and return to find your text marked **Draft** beside the original line. Continue editing, send it, or choose **Discard**. Navigating never posts a comment. In Batch mode, only **Add to review** puts it in the batch.
- **Delivery.** Set per repository in **Settings**. **Immediate**, the default, starts a turn in the conversation that owns the canvas as soon as you post a comment. **Batch** keeps comments as drafts until you click **Submit review**, which sends every draft in one message; any draft can also be sent on its own or discarded, and the agent never sees a draft until it is sent. **Ask** lets you choose immediate or batch the first time you comment on each review. The state of each comment is visible on the thread: draft, saving, queued, processing, replied, no reply (the agent finished without answering), or failed, with a resend for the last two. A comment is never shown as delivered just because you clicked a button.
- **Comment processing.** You can request edits in ordinary comments at any concurrency setting. Under **Settings → Manual review settings**, **Concurrent comments** sets how many sent comments this repository analyzes together. It defaults to **4**; choose **2** or **3** to analyze fewer at once, or **1 (serial)** to process comments one at a time. Each repository keeps its explicit choice, including serial; a repository with no saved choice uses the default. Earlier versions did not store a serial choice, so a repository set to serial before upgrading uses the default; select **1 (serial)** again to keep processing comments one at a time.

  Parallel dispatch and wake-ups are sent immediately. A comment may wait when all slots are occupied or its thread is busy. Workers answer questions or propose edits. The owning conversation applies explicitly requested edits one at a time after current analyses report, rechecks dependencies and verifies the result. A worker does not need write access. If background tasks are unavailable, the owning conversation can analyze the same jobs itself. Normal Copilot permissions still apply.

  An ordinary comment's proposal gets fresh analysis if the diff changed; an outdated ordinary anchor or changed branch or HEAD requires a recheck and resend. An approved agent finding instead keeps its place: the coordinator checks its claim, remedy, and relevant current code in the serialized edit slot, adapting the plan or reporting why no edit is needed. A revision change alone does not restart its worker. There are no checkout copies to merge. The header shows the configured limit and separate queued and running comment counts; each thread shows whether it is analyzing, waiting to apply, or applying. These are comment assignments, not a list of desktop sessions. Delivery mode still decides when comments enter the queue. If the owning conversation goes idle before returning results, that run's unfinished comments fail with a request to resend. See [Comment lifetime](docs/comment-processing.md#comment-lifetime) for the state diagram and scheduling rules.
  If another Self review session is already applying a parallel comment in the same checkout, the competing comment stays available with a conflict message. Check the first edit, then **Resend** the other comment. This works across Pending and All changes when both sessions use the updated provider and share review storage.

  A repository guideline that would auto-save during another comment's edit stays proposed. After the edit finishes, review the proposal and save it manually. Personal guidelines are unaffected.
  While parallel processing is active (the default), click the **Parallelism: N** badge in the header to open Settings with **Concurrent comments** focused.
- **Replies.** The agent answers in the thread with an outcome (answered, changed, blocked, disagreed, or needs input), how it verified the change, and any guideline it proposed or saved. A verified fix automatically resolves the active thread once every user request has been answered; no second Resolve action is needed. A checked agent finding can also be **Already fixed** or **No longer applies**, with required current-code evidence and the same completion rule. Pending follow-ups, blocked work, and unverified replies stay open. History remains available. Clicking an HTTP(S) Markdown link opens it in your system's default browser, not in the canvas. Raw HTML is displayed as text.
- **Learning.** Your most specific path mapping wins. Without one, Self-Review looks for the nearest `.github/copilot-instructions.md`, then an existing suggested instruction root, then the repository root. The first new rule for a prefix offers **Suggest a different mapping if needed**. Confirm the location or move the rule and remember the mapping for next time. Personal rules go to `~/.copilot/copilot-instructions.md`. See [Learned rule destinations](docs/learned-rule-destinations.md) for safety checks, language files, and examples.
- **Review commands.** Type `/` at the start of a comment or reply to see only the built-in Self-Review commands. Use the arrow keys to highlight one and press **Tab** or **Enter** to insert it; Shift+Tab still moves focus. Choose **`/explain`** to ask about the selected lines, file, or overall review without making edits, or **`/learn`** to fix the issue and remember the rule. Copilot asks for clarification if there isn't enough context to infer a rule. Add a question or feedback after the command, or use the thread's context. Commands can be sent now or held for batch submission like any comment. The original comment shows **Lesson learned** only after a verified save.
- **Images in comments.** Paste an image from the clipboard into a comment or reply and use its thumbnail’s remove button to take it out before posting. Comments can contain only images, or mix them with text. Each comment can contain up to four PNG, JPEG, GIF, or WebP images, up to 2 MB each. A batch can include up to 16 MB of images in total. If it exceeds that limit, your drafts stay intact; send some comments individually before submitting the rest. Images are stored locally with the review and attached to the Copilot message.
- **Windows voice typing.** On Windows, focus the comment or reply and press **Win+H** to open the operating system’s voice typing. Self-Review displays the shortcut but does not record audio itself.

For example, `/learn Put private methods after public methods` asks Copilot to fix the class you commented on, check the rest of the file and other changed files for the same issue, and fix matching cases touched by this change. It verifies the edits before reporting the reusable rule. If the change already follows the rule, Copilot explains what it checked instead of making an unnecessary edit. Say **remember only** to skip the fix.

The command prompts live in [`/explain`](extensions/self-review/review-commands/explain/SKILL.md) and [`/learn`](extensions/self-review/review-commands/learn/SKILL.md). The build bundles these Markdown files, and Self-Review loads the applicable sections when delivering a command.
- **Refresh.** Open panels wait for a quiet interval after relevant checkout events before automatically capturing a new revision, whether the changes come from an agent, an editor, or Git. Git-ignored output does not restart this interval. If relevant checkout activity is detected before the new revision is published, the last good revision stays visible and the capture is retried once activity settles. New revisions appear without moving what you are reading: the code line or discussion at the top of the view stays at the same place on screen, even when content above it grows or shrinks. A comment or reply you are typing stays at the same place on screen instead, keeping its text, focus, and cursor or selection. With the same base commit, a line or change draft stays beside its original base lines or insertion site; an identical edit elsewhere does not take it over. Across a base change, the canvas uses surrounding lines to identify the original location. If the location disappears or is ambiguous, the draft stays available above the view. A focused draft in a file or folder can reattach when its change returns, for example after undoing a commit. Text you have selected in code or a discussion stays selected. An open file loads the new revision's whole file before it is shown, rebuilt from the saved diff and base if the working tree has already moved on, so a burst of edits never collapses it to only its changes. An update that leaves the open view unchanged, such as a change to a file you are not viewing or the same update reported again by a second panel on the review, does not redraw it. Refresh progress and errors appear in the fixed bottom status bar; long errors remain contained there with **Retry** available. The provider watches the working tree and relevant Git metadata (including linked-worktree HEAD/index, shared refs, and submodules) and stops watching when the panel closes. The uncommitted count skips files Git reports as modified only because of stale index metadata, without rewriting the index. Scope, base, filters, threads, and composer text stay intact. In-progress file, line, and change comments stay visible against their original revision, even if a file leaves the diff, while the refreshed diff accepts new comments on the same lines. Pinned comment text and its original location survive reloads and scope switches. Full-file selections outside saved hunks recover their original content from the saved diff and immutable base. Threads follow their code when lines shift; if the code is gone, the original snippet is marked outdated, not resolved. **Refresh** remains available while changes are ongoing or if watching fails; watcher errors are logged.
  Unposted replies stay with their threads, even when the original code becomes outdated. If a thread is outside the current view, choose **Resume reply** to return to it.
- **Statuses.** Threads are active, resolved, won't fix, or closed. Verified fixes resolve automatically; **Resolve** remains available for an explicit decision. **Reactivate** or a new user reply reopens a completed discussion without deleting its history. For a finding, an old fixed outcome no longer masks the reopened request, and the previous automatic decision is not replayed. On an agent finding, the status button sits beside **Approve** and **Discuss**, above the reply box. The button shows progress while saving and reports a failure without changing the status. Use the status dropdown for won't fix and closed. Collapse or expand any thread without changing its status or losing its replies. See [Completion and reopening](docs/workflows/agentic-findings.md#completion-and-reopening).
- **Review controls.** The revision badge sits with the review title, branch, and base; Git state and Copilot status follow. When GitHub CLI finds a pull request for the reviewed branch, the header shows its state (see **Pull request status**). Click the PR in the header or History to open it in your default browser. No link appears without a matching PR, and more than one open PR for the branch is reported as an unknown status. The header offers **Run agentic review** and a compact **Settings** menu for agent-review and manual-review settings. Delivery mode, auto-save status, and draft submission remain visible below. The scope dropdown and **Filter** sit under **Files** in the sidebar. **Run agentic review** is the only launcher; the **Agent reviews** view does not repeat it.
- **Pull request status.** Self-Review asks GitHub CLI (`gh pr list --state all --head <branch>`) for the reviewed branch's pull request when the canvas loads, on **Refresh**, every two minutes while the canvas is visible, and when it becomes visible again after that interval. An open PR is preferred; otherwise the most recently merged, then the most recently closed one is used. Lookups are limited to five seconds and never block loading the review. The header shows one of:
  - **PR #N · Awaiting merge** while it is open. A separate **Not in PR #N** pill counts what the PR does not contain yet: local commits after the PR's head and uncommitted files. Without a PR, the plain uncommitted count stays as before.
  - **Completed · PR #N merged into main · 3h ago** once it has merged, with the merge time on hover and a link to the PR. An **After PR #N** pill counts commits and uncommitted files added since its head.
  - **PR #N closed without merging**, which leaves the review active and unchanged.
  - **PR #N · status may be stale**, or **PR status unknown** when no state was ever read, if the last lookup failed (for example, `gh` is missing, signed out, or offline). The tooltip has the error and the last successful check. A failed lookup never marks a review completed; a review that was already completed stays completed.
- **Completed reviews.** The first time an **All changes** review sees its branch's PR merged, it records the completion with the review, and these changes follow:
  - **Delivered changes leave All changes.** When the PR's head commit is in your branch, All changes compares against that head instead of the base, and the top bar shows **vs PR #N head**. Only later commits and uncommitted or untracked files stay listed, so work added after the PR is never hidden. This does not rely on the PR's commits reaching the base, so squash merges work. If the head commit is not in this clone, a **Delivered changes not separated** warning appears and the full comparison stays; fetch the PR head and **Refresh**. If the branch no longer contains the head, for example after a reset to `main`, the normal comparison is used with just the completed label. **Uncommitted changes** is unaffected and never records a completion.
  - **Comments move to history.** Threads that existed when the PR merged leave the overview, active counts, and **Active threads**, and keep their status: an unresolved comment stays unresolved in history, so archiving never implies it was fixed. They can no longer be replied to, resolved, reactivated, sent, or approved, by you or the agent, and **Submit review** skips their drafts. The one exception: the agent can still post its answer to a comment it was already sent before the merge. Comments started after the merge are normal active threads.
  - **Delivered in PR #N.** This sidebar entry below **Lessons learned** opens a read-only history view with the completion summary, the delivered diff (the last revision captured before the merge), and the archived comments with their original disposition and replies.
  - **Start follow-up.** Select archived comments in the history view and click **Start follow-up** to carry them into the current work. Each becomes a new held draft that quotes the original comment, its disposition, and the PR, anchored to the same lines if they are still in the active diff, otherwise to the file, otherwise to the overview. The drafts stay held in every delivery mode until you send them, the originals are not modified, and no agent is started.
- **Agentic review.** Enter two to four reviewers: exact model IDs available to your session, or `copilot-fusion`. Without saved defaults or a previous run, the dialog suggests `mai-code-2`, `gpt-6.2-sol`, and `gpt-6.2-astra`, in that order. You can edit the list; nothing runs until you click **Run review**. Choose review, simplification, or both. Optionally add a goal, acceptance criteria, spec reference, or review guidance. By default each reviewer runs in its own review sub-session (see [Review sub-sessions](#review-sub-sessions)); **Where reviewers work** can instead keep them as background agents in the owning conversation. Either way this consumes credits. Models are never silently substituted: unavailable models and failed reviews are shown explicitly. Each reviewer can report up to 20 findings labelled with its model, category, severity, and assessment. **Approve** sends a confirmed, actionable finding to the coding agent for implementation; **Discuss** opens its reply box without requesting a fix. Manual review remains available throughout.
- **Agent review defaults.** **Settings → Agent review settings → General** configures models, focus, guidance, and **After the review**. Choose **Save defaults** to apply these choices across repositories without starting work. **Run with saved defaults without asking again** enables one-click review of the current scope and revision. Opening the canvas never starts a run. Existing profiles without a fix policy stay read-only until you change them; saved single-model profiles still prompt for a second reviewer. The `get_agent_review_settings` and `set_agent_review_settings` canvas actions use the same user profile in `~/.copilot/extension-data/self-review/settings.json`. Host permissions always apply.
- **After the review: automatic fixes.** Choose **Apply all eligible findings** (the new-profile default), **Apply Required and Critical findings only**, or **None** to discuss findings but approve every fix manually. Required and Critical refer to the final **merge priority**, not the impact rating. Optional and Nit fixes can still be approved individually. **Read-only review** skips triage as well as fixes. Save the choice in **Agent review settings → General** for future runs; changing the default does not reprocess earlier findings.
- **What gets applied.** The consensus sub-session (or a separate child discussion for background reviewers) recommends **fix**, **skip**, or **needs your input** and records why. Only confirmed, actionable **fix** decisions with evidence and no FYI vote qualify for automatic delivery. Edits do not cancel approved work: the coding agent checks the relevant method, callers, contracts and dependencies before editing. It can record **Already fixed** or **No longer applies** with evidence instead. Unsafe remedies remain blocked; judgment calls go to you. Triage can consume additional credits and is not requested after a failed run or when there are no published findings.
- **Agreement and usefulness.** Only findings every selected reviewer supports are published by consensus. Reports with the same issue, remedy, scope and assessment may share a thread; original anchors, evidence, and votes remain available. The published severity is the median of agreeing votes (the less severe of two). An FYI vote keeps a finding discussable but not approvable. Missing votes prevent publication; agreement does not prove correctness. After child discussion, **fix** counts as useful, **skip** as not useful, and **needs your input** stays unrated. Your **Useful / Not useful** vote overrides the child's assessment for that finding only. Each finding counts once, independently of whether its thread is open, resolved, or closed. Reviewer agreement is never counted as usefulness. The **Useful** column in **Agent reviews** shows these ratings for each model and the run; hover for the counts.
- **Review cost.** For a sub-session run, the run header sums the AI credits recorded in the root, reviewer, and consensus sub-sessions' own session logs; this excludes the owning conversation's kickoff turn and implementing fixes. For a background run, it sums the selected reviewers' reported AI credits across independent review, discussion, and voting, but not the later child discussion or implementation. Missing or incomplete usage produces a labeled **subtotal**; if nothing was recorded, the cost is **unavailable**, never assumed zero. Older runs are not backfilled from elapsed time or token estimates.
- **Agentic review activity.** Open **Agentic review running** to see each reviewer's live status. **Report ready** means its initial findings were saved, not published; a failed report blocks consensus without discarding the other reports. Choose **Open Agent reviews** for the full run.
- **Agent reviews.** The page shows one run at a time. Pick another from the **Review** list: runs are newest first and labeled with revision, current work status, start time, and active/total discussions. After review and consensus finish, the header and picker show **Deciding fixes**, **Fixes queued**, or **Fixes in progress** while work is underway. **Needs attention** means outstanding work is waiting for approval, input, or recovery; **Completed** means no active findings or pending decisions remain. The stored review result stays completed throughout, and edits alone do not invalidate it or cancel approvals: each finding is rechecked against current code before it is applied, so changed code needs no action and is not flagged. When the code has changed since the shown run, **Rerun on rN** beside the picker optionally starts a new review of the current revision; the older report stays available. The header also shows active/total discussions, nonzero categories (**Bugs**, **Simplifications**, **Suggestions**, or legacy **Issues**), counts by merge priority, estimated simplification, **Total AI credits**, and review wall-clock **Duration** last. Reviewer runs retain **Running**, **Stopping…**, **Incomplete**, **Failed**, **Stopped**, and **Closed** states. **Stop review** appears while reviewers are active. Below the header, **Decisions** counts fix, skip, and needs-your-input outcomes. See [Displayed work status](docs/workflows/agentic-review.md#displayed-work-status).
- **Next step.** When a finished run still has work awaiting approval, this panel explains the recorded policy and decisions. **Apply N findings**, or **Recheck & apply N findings** when context changed, sends eligible outstanding work to the coding agent for current-code checks. Skipped, not-useful and historical findings remain available for individual inspection and explicit approval where eligible. Existing approvals are not sent twice. **Always apply all eligible findings** sets that default for new reviews; **Set up automatic fixes…** opens settings when you have none saved.
- **Model comparison.** One row per reviewer: **Useful** (useful kept findings / all kept findings, including unrated findings), agreed **Simplifications**, working **Time** split into review and discussion and voting, and **AI credits**. The usefulness bar shows useful, not useful, not rated, and not kept proposals; hover for their counts. Until the run completes, each row also says what that model is doing or why it has no report. Sub-session runs add **Consensus** and **Root** rows; their times appear once the run ends. The consensus row retains the proposals → distinct → kept summary, and each finding names the models that proposed it, without duplicating those details in extra columns. Click a model to show only its findings. Tokens are not recorded; AI credits are the billing unit.
- **Findings.** Findings are grouped by merge priority (**Critical**, **Required**, **Optional**, **Nit**, **FYI**), outstanding findings first, with **All**, **To address**, and **Addressed** filters. **Fixed** means an agent reported a change with verification; **Already fixed** and **No longer applies** record an evidenced current-code check without an edit. These are completed outcomes, not another request to resolve the discussion, and no longer count as outstanding fixes. Their history remains inspectable. Other statuses are **Open**, **Won't fix**, **Resolved**, and **Closed**. **Required / Optional** is the group heading (hover it for what it means) and is not repeated on each finding: it tells you whether a fix is needed before merge. An older finding keeps **Approve** when every contributing file's complete diff is unchanged against the same baseline; this is a fast path, not proof that its dependencies are unchanged. Other contexts offer **Recheck · rN** and **Recheck & apply**, not rejection. A missing original anchor is labeled **Original code changed**; it does not establish that the finding is obsolete. Each finding row shows **Criticality: Critical / High / Medium / Low** when rated, and the summary counts findings by criticality (for example `Criticality: 1 High · 1 Medium · 4 Low`). Criticality rates the consequence if left unfixed (Critical means security exposure, data loss or corruption) and orders findings within each merge-priority group; **confidence** reflects evidence and reviewer agreement. Older findings show no row badge, count as **not rated** in the summary and say **Not rated** in their evidence; they are not rescored. Click a finding to expand its problem, original code with **Show in the diff**, **Outcome** with evidence, the child's decision, approval and **Discuss** actions, and replies; click the row again to collapse it. Expanding or collapsing keeps the clicked row where it was on screen, even when another expanded finding above it collapses. The expanded finding does not repeat the row's tags, status, title or location; its problem continues after the first sentence the row shows as the title. The row's status is the finding's only status; use **Resolve** or **Reactivate** beside **Approve**, or the thread's status dropdown in **Discussions** for won't fix and closed. Outcomes are agent reports, not independent canvas verification; resolving a discussion alone does not mark a finding fixed.
- **Simplification.** Runs that review for simplification (**simplify** or **both** focus) report each opportunity, including Ponytail's, as an ordinary **simplification** finding: grouped, discussed, voted on, and approvable like any other. This section lists the agreed ones with each one's estimated line change (for example **−6 lines**); click one to open the finding. The header aggregates only **confirmed** simplifications; other assessments stay in the log without inflating or suppressing savings. For example, replacing 16 added lines with 4 in a 60-added-line diff gives **Estimated 20% fewer added lines**. Each finding uses the most conservative estimate among the reviewers who proposed it. Hover for the counts. It is not the percentage of proposals accepted or a measured post-fix saving. No confirmed simplification, a confirmed simplification without an estimate, or overlapping estimates give **Not estimated**; a genuine zero-saving estimate remains available. Runs from before this change kept Ponytail proposals separate: their section lists agreed and not-published proposals with each model's wording, evidence and votes (proposals from a run that ended before voting stay under **Reported, not voted**), and their top-level simplification report appears under its run rather than in the Overview. Standalone reports do not count as outstanding findings.
- **Review log.** Collapsed at the end of the page: each model's coverage and verification, **Not published** findings with every vote and reason, **Review setup** (goal, guidance, review skills, and root-session details), and column and badge definitions.
- **Interactive walkthrough.** [Inside an agentic review](docs/agentic-review/README.md) is a standalone visual guide with playback, clickable session roles, and example votes. Explore parallel review, consensus, publication, fix policies, usefulness ratings, Stop, and failures without starting real agents. The guide uses labeled sample data and ships as static assets, ready for hosting when desired; its README explains local preview and publishing.
- **Discussion counts.** **Overview**, files, folders, and **Agent reviews** use **active/total discussions**, for example **0/23 discussions**: zero requiring action out of 23 threads retained in that scope. A published finding starts one discussion; a manual question can start one too. Replies and additional reviewers do not increase the total. Fixed, resolved, closed, ignored, and stale threads remain in history: fixing the last issue changes **1/23** to **0/23**, and reopening it restores **1/23**. There is no separate badge repeating the active count. **Agent reviews** counts published finding discussions across runs; its run summary and picker use the same format for each run. Standalone reports and unpublished candidates are excluded. Overview counts review-wide and unplaced discussions; files and folders count discussions on their paths, so these scopes overlap and are not additive. Unapproved findings from a superseded run or with an outdated anchor leave the active count. A newer revision alone does not disqualify a finding; approved fixes still count until addressed. Failed or running replacements do not supersede the last completed review. **Lessons learned** flags only proposals awaiting a decision. See [Counts and historical work](docs/workflows/agentic-findings.md#counts-and-historical-work).
- **Review revisions.** Agent reviews use a pinned diff in the current scope, including path restrictions set when opening the review but not sidebar filters or held manual drafts. Each run keeps its published total, decisions and discussions in history; a missing run's threads appear under **Other agent comments**. **Last review failed** describes the latest failed run; **Copilot busy** describes the conversation, not reviewers. See the [design study, evidence contract and tradeoffs](docs/review-designs.md).
- **Local storage.** The canvas is served from `127.0.0.1` with a per-panel token. Reviews and your learning and delivery settings are stored in `~/.copilot/extension-data/self-review`, never in the repository. Sending comments or running agent reviews shares the relevant context with your Copilot session and selected models; the canvas does not publish comments to GitHub.

Symlinks are shown as their link-target text, not the contents of the target. Full-file selections are checked against the saved revision before creating an anchor or delivering code context; refresh and check the selection again if the file has changed.

Concurrent sessions coordinate storage updates with exclusive lock files. A lock timeout reports the exact path rather than risking lost updates. If a crashed provider leaves a lock behind, stop all self-review providers before removing that specific lock file under `~/.copilot/extension-data/self-review/locks`.

## Review sub-sessions

Agentic reviews run in review sub-sessions by default. In the desktop session tree, **Agentic review r12** contains a **Review: _model_** chat for each reviewer and a **Consensus** chat for their discussion. The pinned revision stays the same even if the checkout changes. The coding conversation receives the result and questions; eligible fixes enter normal comment delivery.

**Keep the review sub-sessions afterwards for inspection** is on by default. **Stop review** prevents further phases and keeps restart blocked until pending launches, admitted messages, and child shutdowns are accounted for. Idle sessions waiting for replies are not failures. **Where reviewers work** can instead select background agents in the owning conversation.

Read [Agentic review runs](docs/workflows/agentic-review.md) for the state diagram, creation sequence, role ownership, discussion/voting, shutdown barriers, failure recovery, and timing/cost evidence. Read [Agentic findings](docs/workflows/agentic-findings.md) for what happens after publication.

## Review guidance and bundled skills

In a background run with only named models selected, **Run agentic review** starts read-only background tasks directly in the owning session. It does not enqueue a chat message or require another turn. These reviewers are SDK tasks, not separate chats: Self-Review does not create entries for them in the desktop app's session tree. Use **Agent reviews** in the canvas to see their status. The provider sends discussion and voting to the same workers, retires them after voting, and publishes only unanimous findings. Host permission and model availability still apply. **Stop review** cancels only this run's workers and keeps restart blocked while work may still be active. For a conversation-based run whose kickoff is still queued, Stop withdraws that exact message when the host supports it; its reviewers show **Not started**. If an upgrade missed a kickoff's delivery, the provider checks the owning conversation's history for that exact message before accepting an acknowledged stop at idle. Dismissing the activity popover does not stop the review, and no review runs automatically.

In a background run, Copilot Fusion runs through the `copilot-fusion` reviewer. It is not a subagent model ID: the owning conversation starts one coordinated child chat session with the Auto model and the host's Copilot Fusion tier (for example High), gives it the pinned diff and the same read-only rules, and validates its findings like any other reviewer's. Child messages are provisional until the child finishes; the coordinator then reconciles its replies before saving one immutable result. Its result can arrive after the conversation's turn ends, and the canvas shows it as awaiting the child session until then. If the host cannot create the child session, or Auto or a Fusion tier is unavailable, the run reports a failure for `copilot-fusion`; it never substitutes a model or changes your conversation's model to emulate Fusion.

Reviewers read repository standards and relevant tests, check the stated intent rather than inventing requirements, and focus on evidence rather than stylistic quotas. In direct runs the selected reviewers cross-check the candidates against the pinned change, baseline, callers, guards and tests in discussion; in conversation-based runs the owning conversation also validates them. Neither path launches an extra validator model. Missing context or a spec that could not be read is a reported limitation, not a pass.

Each finding records source/requirement evidence, a baseline comparison, and validation reasoning or limits. Assessments are **Confirmed**, **Pre-existing**, **Rejected**, or **Unverified**. Only confirmed findings with evidence and an actionable severity can be approved; informational **FYI** findings (including any group a reviewer voted FYI) and the other assessments remain available for discussion. Older suggestions without this evidence also require discussion or a fresh review. Agreement between models is not proof, and a review with no findings is valid.

These assessments are supplied by the coordinating agent. The canvas checks the report's structure, locations, and revision, but does not independently prove a claim or attest that a model ran tests. The per-model **Coverage and verification** summary distinguishes inspected code, checks actually performed, and missing evidence. Review itself does not mutate files or run builds; verification requiring execution needs separate authorization. After approval, the coding agent rechecks the finding before making changes.

Simplification is scoped to the reviewed material and must preserve behavior: outputs, errors, side effects, ordering, and prose meaning. Reviewers first establish why the existing code or content exists, then propose a concrete improvement in comprehension, not merely fewer lines. Generic cleanup advice does not override repository conventions or justify unrelated refactoring.

**Self-Review ships three review skills and uses them by default.** Unmodified copies of these upstream files are bundled with the extension, so no host skill discovery, Agent Finder, or installation is needed:

| Skill | Upstream (pinned release) | License | Role |
| --- | --- | --- | --- |
| [`code-review-and-quality`](https://github.com/addyosmani/agent-skills/blob/0.6.15/skills/code-review-and-quality/SKILL.md) | addyosmani/agent-skills 0.6.15 | MIT | Review findings |
| [`code-simplification`](https://github.com/addyosmani/agent-skills/blob/0.6.15/skills/code-simplification/SKILL.md) | addyosmani/agent-skills 0.6.15 | MIT; upstream says it is adapted from Anthropic's Apache-2.0 code-simplifier | Simplification findings |
| [`ponytail-review`](https://github.com/DietrichGebert/ponytail/blob/v5.3.3/skills/ponytail-review/SKILL.md) | DietrichGebert/ponytail v5.3.3 | MIT | Simplification findings (simplify or both focus) |

Each skill is pinned to a tagged upstream release. [`extensions/self-review/bundled-skills/manifest.json`](extensions/self-review/bundled-skills/manifest.json) records the release commit, the last commit that changed the file, and a SHA-256 of its text; [`NOTICE.md`](extensions/self-review/bundled-skills/NOTICE.md) and `licenses/` carry attribution and the license texts (the Apache-2.0 text is included conservatively). Self-Review checks the hash before each run and fails the run instead of sending a modified file. Updates are manual: replace a file with a newer tagged release and update the manifest.

To see whether an update is available, run `npm run check-skill-updates` (add `-- --json` for machine-readable output). This read-only check never changes the bundle. For each skill it reads the upstream repository's latest published GitHub release and fetches the skill file at that release. It then reports one of three results: the skill is on the latest release; a newer release exists but the skill text is unchanged; or a newer release changed the skill text. It exits with 0 when every skill is on the latest release, 1 when a newer release exists, and 2 when a check could not complete. Causes include no published release, a network failure, a rate limit, a release that is not newer than the pin, or a different release tag on the pinned commit whose order cannot be established (version tags such as `0.6.16` or `v5.3.4` are ordered numerically). Failures are reported, never treated as up to date. Set `GITHUB_TOKEN` or `GH_TOKEN` to raise the GitHub API rate limit. The script does not schedule itself; run it manually or from an automation of your choice.

When a review starts, the full text of each selected skill is placed in the review request and passed verbatim to every reviewer, including the Copilot Fusion child session. The text is reference guidance: it never overrides the run's read-only rules, pinned scope, or report format, and reviewers are told not to substitute a host-installed skill with the same name. With all three selected this adds roughly 40 KB to the request. The run record keeps each skill's name, release, commits, and hash, not its text.

Open **Review settings** in the **Agentic review** panel and select the **Review skills** tab. All three skills are checked by default; uncheck any you do not want. Click **Apply for this review** to use that choice for this review's runs, including later one-click runs, without saving defaults or starting a review; **Run review** in the run dialog applies its choice the same way. To change the default for every repository, also check **Save these skill choices as my defaults across repositories** and click **Save defaults**; a saved empty choice opts out of all skills. Saved choices live under `reviewSkills` in the local settings file; until you save one, all bundled skills are used. Older saved host skill names (for example `plugin:code-simplification`) map to the bundled skill with the same name. On `run_agent_review`, `skillNames` overrides the saved choice and `skillNames: []` opts out. Choices do not affect a run already in progress.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-review-dark.png">
  <img alt="Agent review settings, General tab: models, focus, guidance, and user defaults, with a Review skills tab and no Run button." src="docs/images/agent-review-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-skills-dark.png">
  <img alt="The Review skills tab: the three bundled skills checked by default, each with its upstream release link, file commit, and license, and an unchecked save-defaults option." src="docs/images/review-skills-light.png">
</picture>

Addy's skills guide normal review findings. Ponytail review is distinct from the session-wide `ponytail` coding mode: its upstream read-only workflow checks correctness, safety/load/tests, and lean alternatives. In Self-Review, reviewers report its validated opportunities as **simplification** findings with source/baseline/validation evidence and a line estimate, so they are deduplicated, discussed, voted on, and approved like every other finding. Review-only focus does not assess simplification, so it reports no Ponytail opportunities. Runs from before this change published agreed opportunities as one separate top-level report thread instead; it now appears under that run in **Agent reviews**. Proposed savings are not implemented or measured outcomes, and upstream benchmark numbers do not establish benefits for your change.

You can still ask for other installed host skills in the review guidance field. Reviews name only skills actually applied. Skills do not authorize mutation tests, automatic fixes, extra model calls, commits, publication, or agent reviews; each run still requires explicit authorization.

The built-in review approach draws on [Addy's evidence-based review and simplification workflows](https://github.com/addyosmani/agent-skills), [Matt Pocock's standards/spec separation](https://github.com/mattpocock/skills/tree/main/skills/engineering/code-review), and [poteto's adversarial review perspectives](https://github.com/poteto/noodle/tree/main/.agents/skills/adversarial-review). It works without installing those skills.

## What's inside

| Path | What it is |
|------|------------|
| [`extensions/self-review/`](extensions/self-review/) | The canvas: diff view, threads, comment delivery, and the actions the agent uses to reply. |
| [`skills/self-review/`](skills/self-review/) | The skill that tells the agent how to run the review loop: open the right comparison, process comments, reply, and propose reusable guidelines. |
| [`.github/skills/create-pr/`](.github/skills/create-pr/) | A repository-local workflow for creating or finishing a PR, addressing review feedback, verifying CI, and guarded automatic merging. |
| [`.github/REVIEW.md`](.github/REVIEW.md) | This repository's self-review checklist: check the change against its source issue (Spec) and documented rules (Standards), find open issues it solves, and choose `Closes`/`Refs` links for the PR. |

Any repository can add its own `.github/REVIEW.md`; the self-review skill reads it at the start of every review and follows it alongside the repository instructions.

Canvases are a GitHub Copilot app feature. The skill loads in Copilot CLI too, but without the canvas there is nothing to comment on.
Ask Copilot **"create PR"** to run the workflow; it merges only when its review and CI gates pass and no unusual signals remain. Say **"manual mode"** or **"no merge"** to leave the PR open.
The PR body uses `Closes #N` for a completed issue on a default-branch PR. A partial fix or a PR to another branch uses `Refs #N` and says what remains.
After every push or PR creation, the workflow reuses a verified matching
Self-Review canvas or opens one automatically, preserving the user's existing
review and filters while showing the whole PR on the correct checkout and base.

After a verified merge, the workflow fetches and verifies `origin/main`, then
switches the PR worktree to that fresh tip (detached if another worktree owns
`main`) and refreshes the All changes canvas so the merged PR diff is no longer
shown. It removes the local PR branch only when the worktree is clean and the
branch has no unpushed commits; otherwise it stops and reports without
discarding work. If the merge commit is not on `origin/main` after one refetch,
it defers cleanup and reports the blocker without changing the checkout.

## Updating

```bash
copilot plugin update self-review-canvas@self-review-canvas
```

Then start a new session.

### Upgrading from Manual Review Canvas

This project was renamed from Manual Review Canvas, and its plugin, marketplace, canvas, and skill IDs changed. Replace the old install:

```bash
copilot plugin uninstall manual-review-canvas@manual-review-canvas
copilot plugin marketplace remove manual-review-canvas
copilot plugin marketplace add SergeyTeplyakov/Self-Review
copilot plugin install self-review-canvas@self-review-canvas
```

Then start a new session. On first start, existing reviews and settings are copied from `~/.copilot/extension-data/manual-review` to `~/.copilot/extension-data/self-review`. The old directory is left in place; delete it yourself once you no longer run the old version.

## Hacking on it

[`docs/architecture.md`](docs/architecture.md) describes the layers: the shared
domain model for stored reviews, the provider's domain logic, view models, and
rendering, and how to keep UX and business-logic changes apart.

### Completion-time review

The extension carries its own completion guidance using the SDK's documented
`onSessionStart` and `onUserPromptSubmitted` hooks and `additionalContext`.
After finishing a code-changing task, the agent is instructed to open the
matching human-led review if none is open, or propose it with an explanation when canvas
tools or the provider are unavailable. It discovers live schemas, verifies the
actual worktree and comparison, preserves scope/filters, and reuses a matching
panel and reads its checkout, scope and revision to verify the result. Open
panels refresh themselves on checkout changes; manual refresh is a fallback,
not a per-edit agent responsibility. Read-only work, explicit opt-outs, and comment-processing review loops
are excluded. Opening a diff never starts an agent review or authorizes
commits or publication.

This is **advisory agent guidance**, not a guaranteed automatic-open feature:
these hooks run at session start and prompt submission, not at verified task
completion, and cannot force a tool call. The extension does not send itself a
completion prompt or infer completion from an idle event. Existing sessions
need the updated extension loaded before the hooks can supply this context.

### Development checks

Clone the repo, then run `copilot plugin marketplace add <path-to-clone>` and
`copilot plugin install self-review-canvas@self-review-canvas`. The checked-in
`extensions/self-review/dist/` is the generated runtime distribution, so installing
the plugin does not require TypeScript or a build step. The root `extension.mjs`
remains the discovered entry point and forwards to emitted `dist/extension.mjs`.

Development checks require Node 22.12+ and npm. From the repository root:

```bash
npm ci --ignore-scripts --omit=optional
npm run typecheck
npm test
```

For just the [parallel comment assessment](evals/parallel-comments.md), run
`npm run eval:parallel-comments`. It checks the per-repository parallel default and serial choice, ordering, and
coordinated edits. A provider integration test sends two comments through the
canvas HTTP API and verifies the second gets a reply while the first is still
processing. The host and workers are simulated; the assessment includes a
separate live check for real-agent answers and edits.

`npm run build` compiles the TypeScript provider and browser renderer to ESM and
copies static browser assets and bundled skill snapshots into
`extensions/self-review/dist/`.
`npm test` performs that build first, then exercises the emitted modules and an
installation-shaped copy. A test (including its hooks) that runs longer than two
minutes fails instead of stalling the run. It ends with a build-watcher check
that rebuilds a disposable source copy and distribution under `.build/` to confirm
an open canvas still hot-reloads verified assets after a source edit. It uses the
same compiler and publisher as a normal build, restricted to a marked watcher
fixture, and checks that identical builds preserve live files without reloading.
It never edits the checkout's tracked CSS. Even a lock that prevents fixture
cleanup cannot leave tracked output dirty; cleanup errors retain any original
assertion failure.
Commit generated `dist/` changes together with source changes; CI checks that
the distribution is up to date.

The provider captures a verified browser-asset snapshot at startup, shared by
every canvas it opens. Installing a different provider build leaves existing
sessions serving their compatible snapshot, including on manual page reload.
Reload extensions in each session to use the new provider. A checkout rebuilt
in place still hot reloads completed UI-only changes: the generated
`browser-assets.json` checks every browser file and all Node compiler outputs,
including shared contract modules. Each emitted provider module checks the same
compiled build identity, so replacement during startup fails closed rather than
mixing loaded code with a newer asset snapshot. Changes to provider code or shared contracts
require a provider reload; incomplete builds keep the last compatible assets
and log the reason. This intentionally favors compatibility over showing a
partially installed update.

For a local provider installation, `npm run deploy:provider -- deploy --backup
<new-backup-directory> --receipt <new-receipt.json>` checks that the checkout's
distribution matches a fresh build, verifies a hash-checked backup, and replaces
only the installed `dist`. It publishes file by file into the existing
directories, removing obsolete files and writing `version.json` last, so it
works while a running provider or open canvas watches them, including on
Windows. If the new files cannot be installed and verified, it restores the
previous distribution; if that rollback also fails, the error names a verified
copy of the previous distribution that it keeps. Reload the provider through
the host afterward, then run `npm run deploy:provider -- verify --receipt
<new-receipt.json> --url <provider-url>` to compare files and the served build
ID. If that served-build verification fails, restore the retained backup rather
than leaving the unverified build installed. To roll back, use
`npm run deploy:provider -- restore --backup <backup-directory> --receipt
<new-receipt.json>` and reload again. Verify the restored build against the
backup with `npm run deploy:provider -- verify --backup <backup-directory>
--receipt <new-receipt.json> --url <provider-url>`; without `--backup`, verify
compares against the checkout. The provider URL can be the canvas URL, including
its `t` authentication parameter. Each operation writes a JSON receipt with
file hashes, build IDs, Git commit, and before/after data-directory manifests; it
reports changes to that directory, listing the added, removed, and modified
paths in the error and the receipt's `dataChanges`, but does not modify reviews,
settings, or learned rules. An open review rewrites its `review.json` only when
the refreshed review differs, so files read during deployment do not register
as data changes. Receipts and backups must not already exist. `--checkout`,
`--install`, and `--data` select alternative paths; defaults are the current
checkout and the user's Copilot installation and data directories. Keep backups
and receipts outside all three directories. This is separate from the build and
does not reload or install the provider automatically.

The SDK package is a **development-only** source of its public canvas types, pinned
for reproducible checking; the installed Copilot runtime still supplies the SDK at
run time. No extension-local SDK installation is needed. If `tsc` or SDK declarations
are missing, run the install command above rather than substituting ambient stubs.
CI runs the same type checks and regression suite on Ubuntu with Node 22.12.0
and current Node 22, and on Windows with current Node 22. Each CI job times out
after 15 minutes, including builds and cleanup; locally, the two-minute timeout
applies to individual tests rather than the whole run.

All handwritten implementation code is TypeScript: the provider and backend live
in `src/`, including the renderer in `src/web/app.ts`; tests, development scripts,
and screenshot tooling are also compiled and strictly checked. The Node and browser
projects use separate libraries and ambient types, with shared contracts in
`extensions/self-review/types/contracts.d.ts`. Compile-only negative fixtures
ensure invalid settings modes, request envelopes, and checkbox values are rejected.
External HTTP, SDK, and persisted data still receive runtime validation; migrating
the implementation does not change stored reviews or settings.

Development tooling and tests compile into ignored `.build/` output before
execution, rather than relying on native TypeScript stripping, so Node 22.12+
remains supported. The checked-in `dist/` stays host-facing JavaScript ESM; the
one-line `extensions/self-review/extension.mjs` is the required discovery bootstrap.
Generated output, minimal platform bootstraps, and unmodified third-party snapshots
are the only JavaScript exceptions. Repository instructions require TypeScript for
new handwritten code as well.

The screenshots in this README come from a script that builds a demo repository, seeds a review, and captures the real canvas in light and dark themes with Playwright, using your installed Edge or Chrome. It never installs third-party skills or dispatches agent reviews. Build the runtime first:

```bash
npm run build
cd docs/screenshots
npm install
npm run render
```

Pass `-- --keep` to `npm run render` to leave the demo review running and print its URL.

To work on image diffs in parallel, use one branch and worktree per session. From the worktree root, run `npm ci` on first use, then `npm run preview:images`. Open the printed loopback URL and select `settings.png`, `added.png`, or `removed.png`. Each run uses that worktree's build, a temporary Git repository and review store, and its own port. It does not install or reload the shared Copilot provider or send comments to an agent. Stop it with Ctrl+C.

Run `npm run render -- --check-refresh-layout` from `docs/screenshots` after building to check that the file tree, Overview pane, and Refresh button stay in place during refresh, an error, and a successful retry. This opt-in check uses the same browser prerequisites and does not regenerate screenshots.

For a focused check of the Agent reviews screen, run
`npm run scenario -- --scenario=agent-reviews` from `docs/screenshots`. It builds
the runtime first, then runs only that real-browser scenario in light and dark
themes, including narrow layouts, without writing screenshots. Add `--capture` to
update its README screenshots. The scenario shares its fixture and assertions with
the full screenshot renderer.

## Status

Early. Issues and PRs welcome.

## License

MIT. See [LICENSE](LICENSE).
