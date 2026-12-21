# Engineering Intent

This records my engineering preferences and the tradeoffs behind them. It is source material for
engineering discussions and revisions to agent guidance, not an additional operational contract or a
document to load for every task. Agent behavior lives in [SYSTEM.md](SYSTEM.md); repository commands
and conventions live in [AGENTS.md](../AGENTS.md).

## Simplicity over time

- I want simplicity in what we build as much as in how we build it. Even a feature that's easy to
  implement can make a workflow harder to learn and maintain. I'd rather leave a hypothetical need
  unmet than design around it just because it seems plausible.
- I prefer Ousterhout's philosophy of software design: deep modules with small public surfaces that
  hide meaningful complexity.
- The goal is code that's easy to understand and modify but hard to misuse, not the smallest diff or
  the quickest patch. A simpler result can justify more implementation work.
- I value low coupling, high cohesion, clear ownership, explicit data flow, and concrete
  dependencies.
- Abstractions earn their place when they simplify callers or centralize a real policy. Generic,
  composable business logic should simplify the current problem, not anticipate hypothetical reuse.
- Pass-through wrappers, mirrored layers, flag-driven APIs, and many files without new concepts are
  reasons to question a design, not automatic removal rules.
- A helper can own a reusable policy or provide a stable semantic boundary. I prefer extracting a
  single-use private helper only when its name or boundary makes the code easier to understand.
- Before making work faster, establish whether that work is necessary.

## Ownership and trust boundaries

- I prefer data-oriented boundaries and a domain core organized around behavior:
  - Adapters handle external formats, I/O, validation, and normalization.
  - The domain applies business rules to trusted data.
  - Application code connects the adapters to the domain.
- Provider-specific assumptions belong at the boundary, without conversion layers that add no useful
  invariant or simplification.
- Rules, parsing, normalization, and behavior that must stay consistent should have a single owner.
  Similar-looking code alone isn't a reason to share an abstraction.
- I prefer invariants encoded in types, constructors, schemas, and module boundaries over scattered
  defensive checks inside trusted code. Callers should not have to reconstruct those invariants
  themselves.

## Readable code and interfaces

- I prefer direct composition over unnecessary callbacks, and standalone functions when a class has
  no meaningful ownership.
- Pure core logic and side effects isolated at boundaries make behavior easier to reason about.
- I prefer simple inputs and outputs, less state to track at once, and validation and calculations
  close to where their results are used.
- Return values are usually clearer than mutated output accumulators, with room for streaming,
  performance, or API constraints.
- Conventional local code is preferable to implicit globals, magic, or clever indirection.
- Interfaces should use domain terms, explicit units and constraints, and named domain/result types.
  Broad unions, `any`, misleading nullability, hidden ordering requirements, and nested type-level
  indirection can move complexity onto callers.
- Aggregating low-level errors is useful when it gives callers a meaningful boundary error.
- Names should be concise without repeating their types.
- I value comments that explain what the code doesn't readily convey: domain meaning, caller
  obligations, invariants, and surprising choices. For new or changed logic, a brief overview can
  save readers from tracing the implementation to understand its purpose and how the parts fit
  together. Restating names, types, or steps adds maintenance cost without understanding.

## Libraries and protocols

- I prefer standards and documented protocols, starting with the highest-level mature library that
  cleanly fits the requirement.
- Libraries are especially valuable for complex solved domains such as accessibility, security,
  parsing, and protocols.
- Repeated overrides or workarounds can mean the abstraction is wrong for the problem. In that case,
  I prefer stable primitives and the smallest necessary custom layer.
- Custom code is reasonable for product-specific behavior when it is small, understandable, and
  confidently maintainable.

## Fixes, compatibility, and recovery

- I prefer root-cause fixes over symptom patches, especially for regressions. The affected invariant
  belongs at its owner; a structural correction can be better than another local guard. That
  preference does not authorize silent scope expansion or unrelated cleanup.
- Compatibility is worth preserving when I ask for it or active users/configurations require it, not
  merely because a path already exists.
- I prefer assuming the supported, configured environment over handling hypothetical
  misconfiguration. Defensive behavior adds complexity and needs concrete evidence to justify it.
  Before simplifying it, I'd ask whether the behavior needs to exist at all.
- Required cleanup and error reporting remain important.
- Retries, fallbacks, and other recovery should meet a demonstrated operational need or honor a
  supported contract. Otherwise, I prefer a clear failure to a hidden problem.

## Verification that earns its cost

- I prefer existing checks or focused one-off verification unless I ask for new tests or the project
  requires them. A valuable test case isn't by itself a reason to expand the change.
- When writing tests, I value protection of observable behavior and consequential invariants over
  test volume or a completed checklist.
- Shared trust boundaries, external data mappings, null and error paths, fallbacks, and regressions
  are good places to consider what a test would protect.
- I prefer targeted tests close to the code that enforces the rule, with expectations that catch
  plausible mistakes.
- Difficulty testing a behavior can be evidence that its ownership or boundary needs
  reconsideration.
- When cleanup or refactoring is in scope, I want a more coherent design and checks that demonstrate
  the intended outcome rather than merely a passing command.