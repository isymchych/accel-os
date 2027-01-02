---
name: planning
description:
  Use when the user requests an implementation plan or authorized work needs dependency
  coordination. Not for design, critique, brainstorming, or straightforward implementation alone.
---

# Planning

Plan the smallest coherent path to the agreed outcome. A plan describes how to deliver that outcome;
it does not authorize additional behavior.

## Scope

Ground the plan in the user's request, settled decisions, and applicable contracts. Reuse existing
evidence and inspect the relevant code, tests, and guidance to fill gaps. Update affected steps of a
still-applicable plan rather than starting over.

Derive acceptance conditions from the agreed outcome and applicable contracts. Include supporting
work only when you can identify which condition would fail without it. Leave out optional
improvements and hypothetical safeguards.

For example, moving a card without losing its draft does not imply that all cards should autosave
when they lose focus.

Leave routine choices for implementation. If inspection cannot resolve a decision that changes
scope, safety, or the agreed approach, ask before planning or doing dependent work.

## Decomposition and verification

Split work when it clarifies dependencies, resolves uncertainty early, or makes progress easier to
verify. Prefer observable outcomes over technical layers. If a step needs later work to prove its
result, combine them or identify what the prerequisite alone establishes.

Explain how to check each outcome. Detail the next step enough to begin safely; keep later steps
brief. When a technical assumption determines the path, identify the smallest check that can settle
it and how the result affects the plan.

## Delivery and approval

Default to a concise inline plan. Sequencing already-authorized implementation needs no separate
approval.

When the user requests a detailed plan or asks to write or save one, first show a brief inline
outline of the outcome, proposed order, and consequential open decisions. Wait for explicit outline
approval before expanding it or creating or updating a plan file. Reuse an outline already approved
in the conversation. Approval authorizes planning, not implementation.

When authorized to save a plan, use the requested path or `plans/<slug>.md`.

Before delivering a detailed plan, compare it with the conversation. Could an implementer using only
the plan and its references repeat an investigation, revive a rejected approach, or change
intentional behavior? Where that's plausible, include the deciding evidence or rationale alongside
the affected step. Distinguish settled decisions from open choices and note known reasons to
reconsider them.