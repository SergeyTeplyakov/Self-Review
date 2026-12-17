# Learned rule destinations

Self-Review keeps learned repository rules beside the part of a repository they apply to, instead of assuming every rule belongs in the root `.github/copilot-instructions.md`. Personal rules keep their existing behavior and are saved to `~/.copilot/copilot-instructions.md`.

## Instruction roots and path mappings

A mapping connects a repository-relative path prefix to an instruction root. The reviewed file chooses the matching mapping with the longest prefix; an explicitly configured empty prefix is the repository-root default. The instruction root is a folder, not the final instruction file:

- General repository guidance goes to `<instruction-root>/.github/copilot-instructions.md`.
- Language-specific guidance goes to `<instruction-root>/.github/instructions/<language>.instructions.md`, with YAML front matter containing `applyTo`.

Mappings and their split setting are stored per user in Self-Review's existing settings store under `~/.copilot/extension-data/self-review`. The key is the repository identity from its `origin` remote, so the same map follows clones and worktrees of that repository. The settings file is outside the checkout and is never committed. Mapping paths are repository-relative; save-time checks reject traversal, symlink redirection, and non-regular instruction files.

## First use and saving

**Auto-save learned rules** is on by default. A previous opt-out stays in effect. `/learn` applies and verifies the recommendation across the current change before reporting the rule, regardless of this setting. With auto-save off, the thread shows a proposal. Confirm or edit the destination before saving. With auto-save on, Self-Review saves the reported rule and reads it back before reporting its location. If the write is unsafe or fails, the proposal shows the reason.

Without a matching mapping, Self-Review looks up from the reviewed file for the nearest `.github/copilot-instructions.md`. If none exists, it accepts a suggested ancestor with an existing `.github/instructions` directory, otherwise it uses the repository root. It saves to the general file first, even for a language rule. The first new rule per inferred prefix offers a different mapping. A suggestion is not a binding mapping: a nested instruction file can still win on the next save.

To confirm or change that location, review the path prefix, instruction root, split setting and actual destination in the thread. Confirming remembers the mapping for later rules. A move verifies the new copy before removing the exact original bullet. Existing guidance is never offered for removal. If the original has been edited or is ambiguous, the move stops. A changed mapping, a stale destination preview or exceeding 100 mappings also blocks confirmation.

If another saved guideline in the checkout uses the same bullet, you can confirm its location but cannot move it out of that file. If saving the mapping or review fails after the rule moves, retry the same mapping on the card. Self-Review checks both files against the recorded move before completing the metadata update without rewriting either file. If their contents no longer match, inspect the files before retrying.

## Split language-specific rules

Each mapping has **Split language-specific rules into scoped files**, on by default:

- **On:** For a language-specific rule, Self-Review uses the exact `<language>.instructions.md` file under the mapped root's `.github/instructions`. If its `applyTo` covers the reviewed file and every pattern in the rule's `applyTo`, Self-Review appends there. If missing, it creates the file with the validated `applyTo`. Topical files are not reused just because their `applyTo` matches.
- If the exact language file exists but its `applyTo` does not cover the reviewed file or the rule's full `applyTo` (for example, the file lists `**/*.ts` and the rule asks for `**/*.ts,**/*.tsx`), Self-Review proposes a separate extension-specific file (for example, `typescript-tsx.instructions.md`) rather than silently narrowing the rule or broadening the existing file's scope.
- **Off:** Self-Review does not require the split. It appends to an existing instruction file under the mapped root whose `applyTo` covers the reviewed file and every pattern in the rule's `applyTo`, or uses that root's general instruction file when none does.
- **Repository-wide rules:** These always go to the mapped root's general instruction file, regardless of the split setting.

Existing scoped instruction files may use comma-separated `applyTo` globs; Self-Review matches any listed pattern and ignores a standard trailing YAML comment. As in VS Code, commas inside a brace group do not separate patterns, a group such as `**/*.{ts,tsx}` stands for each of its alternatives, and matching ignores case. A file covers a requested pattern when it lists the same pattern, a universal pattern (`**` or `**/*`), or a `**/` pattern the requested one narrows (for example, `**/*.ts` covers `src/**/*.ts`).

An ancestor instruction file can inform the agent's suggestion and help avoid duplicate guidance, but it is never a fallback destination for a mapped rule.

## Manage mappings

Open **Settings → Manual review settings** in the canvas. The **Repository instruction destinations** list lets you view, edit, add, or remove mappings and change the split setting per entry. Use an empty path prefix to configure a root-default mapping. Removing a mapping leaves instruction files intact and restores automatic inference when no other mapping applies.

## Example: ErrorProne.NET

ErrorProne.NET has C# source under `src/ErrorProne.NET.CoreAnalyzers` and a tracked root instruction file at `.github/instructions/csharp-documentation.instructions.md`. That file has `applyTo: "**/*.cs"`. A mapping can scope the C# analyzer project while retaining the repository's existing instruction root:

| Path prefix | Instruction root | Split |
| --- | --- | --- |
| `src/ErrorProne.NET.CoreAnalyzers` | repository root (empty) | On |

With this mapping, Self-Review saves C# guidance to `.github/instructions/csharp.instructions.md`, creating it if needed. The existing `csharp-documentation.instructions.md` is not reused for unrelated C# guidance, even though its `applyTo` covers all C# files.
