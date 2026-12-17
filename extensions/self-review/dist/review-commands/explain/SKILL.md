---
name: explain
description: Explain the selected review context without editing it.
---

# /explain

## Purpose

Explain the selected lines, diff, and thread context.

## When to use

Answer the comment's question; without a question, explain what changed, why it matters, and any relevant tradeoffs. Separate verified behavior from assumptions and call out missing context rather than inventing intent.

## Guardrails

Answer in this thread. Leave code, instructions, and the review description unchanged. Do not implement a suggestion or report lessons for `/explain`.
