---
name: learn
description: Apply feedback across the current change, then remember the rule.
---

# /learn

## Purpose

Treat `/learn` as a request to fix the reviewer's settled feedback in this comment or earlier in this thread, then remember one concise, actionable rule.

## When to use

Use the reviewed location and existing instructions to infer the narrowest reusable scope. For a class-specific layout correction, infer the supported convention for similar files or classes (for example, keep private members at the end of classes that follow this layout), not a one-off instruction about the named class or a universal rule across languages.

## Guardrails

Read existing instructions and check the current code. If the intent or applicability is unclear, ask in-thread; do not invent a preference. Honor explicit limits such as "remember only" or a request to refine just the rule.

Check the reviewed file and the other changed files in the review for the same issue. Fix the reported occurrence and equivalent cases touched by this change, respecting the review scope and exclusions. Preserve unrelated edits and leave unrelated code alone. Run the narrowest relevant check before reporting the rule. In parallel analysis, only propose these steps; the coordinator makes and verifies the edits. Do not commit, push, publish, or edit the review description.

Refine equivalent guidance instead of duplicating it. Suggest the closest applicable instruction root, without asking for a mapping first.

State the rule's applicability in the wording itself. Repository rules use the configured destination for the reviewed file; never assume a fixed repository instruction file or write directly to one. For each repository rule, include a destination suggestion in `lessons`: `pathPrefix` and `instructionRoot` inferred from the reviewed file and existing instructions, plus `kind: "general"` for repository-wide guidance or `kind: "language"`, `language`, and `applyTo` for language-specific guidance. Personal rules go to `{{personalFile}}`; choose personal scope only when the reviewer clearly intends it to apply across repositories.

## Auto-save off

Always post the reusable rule and its scope as a proposal. The reviewer can refine it in-thread or click **Save guideline** to persist the displayed wording and scope.

## Auto-save on

Always post the reusable rule and its scope. Self-Review saves immediately using the configured mapping or an inferred destination. State the generalization without claiming a save yourself. The card reports the verified path and offers a different mapping after the save, or explains why saving failed.

## Reporting

In parallel analysis, return `proposed` with the affected locations, plan and check when a fix is needed. Only the coordinator applies the assigned edit.

After fixing, report `changed` with `verification` and `lessons`. Say what changed and where else you checked. If no edit is needed, report `answered` with `lessons` and explain why in `verification`. If blocked or unclear, report `blocked` with evidence or `needs-input` with a specific question, without a lesson.

For a new proposal, include the exact rule, scope, and sourceMessageId: {{messageId}} in `lessons`. To refine an existing proposal, use its `lessonId` and omit `sourceMessageId` so it stays linked to the original comment. Do not write instruction files or supply `savedTo`; Self-Review owns persistence.
