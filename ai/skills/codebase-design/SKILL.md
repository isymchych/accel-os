---
name: codebase-design
description:
  Use for technical design, feasibility questions, or choosing between materially different
  implementation approaches in an existing codebase. Not for routine implementation, settled
  designs, architecture review alone, or task sequencing alone.
---

# Codebase Design

Find the simplest approach that meets the agreed outcome. A design can reveal technical constraints;
it cannot create product requirements or expand the authorized scope.

## Identify the decision

Separate the desired behavior from the proposed mechanism. For example, showing fresh data when a
page opens may not require live synchronization. Challenge a proposal when a concrete cost or
simpler alternative matters, and explain what would change. Preserve settled decisions unless new
evidence materially challenges them.

## Ground the design

Reuse established evidence. Trace the relevant behavior far enough to identify who owns it, what
callers rely on, and where the change would fit. Distinguish contracts from incidental details of
the current implementation.

Start with the smallest credible change. Could existing capabilities meet the goal, perhaps by
removing a step? Justify new state, interfaces, or dependencies by a need the current system cannot
meet.

## Compare when it matters

Explore alternatives only when the trade-off could change the recommendation. For example, if
ownership is unclear, trace one caller through each option. Which component has the information to
enforce the rule? What must each caller know about ordering or failures?

Look for evidence that could rule out the preferred approach. Run focused read-only checks. If
feasibility remains uncertain, explain the smallest experiment that would settle it and how the
result affects the choice. Obtain authorization before any state-changing experiment.

## Recommendation

For design discussions, recommend a direction inline and explain the deciding trade-off. Distinguish
verified behavior from assumptions. Ask only when a consequential choice needs user input and
inspection cannot resolve it. A conditional recommendation or advice not to proceed may be enough.

During authorized implementation, resolve routine choices directly. Loading this skill adds no
design phase, approval checkpoint, or requirement to present alternatives.

Design discussion alone does not authorize planning, implementation, or document writes. For a
requested design document, follow `$ACCEL_OS/ai/skills/project-docs/SKILL.md` and preserve the
constraints, decision, rationale, and open questions.