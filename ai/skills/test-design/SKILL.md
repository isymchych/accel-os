---
name: test-design
description:
  Use before proposing, designing, writing, changing, removing, or reviewing tests, or assessing
  test coverage or whether a test is worth adding. Applies even as part of a broader task. Not for
  running or formatting existing tests alone.
---

# Test Design

Test the required behavior, not a restatement of the implementation. Reuse existing requirements,
evidence, and test conventions; loading this skill does not restart discovery or grant authorization
to edit files.

## Establish the Contract

Identify the observable behavior, invariant, boundary, or failure mode the test must protect.
Inspect existing coverage and choose the narrowest test seam that can demonstrate the contract.

Add coverage when requested or when it protects against a concrete, consequential regression not
adequately covered by existing verification and its value justifies maintenance cost. Prefer
extending existing coverage. This skill guides the quality of justified tests; it does not require
adding them. A test's ability to distinguish correct from incorrect behavior is necessary, but does
not alone establish its value.

## Choose Independent Expectations

Derive expected results from requirements, documented contracts, or independently worked examples,
not by reproducing the implementation's calculation. If the contract is unclear, resolve the
ambiguity rather than treating current behavior as the required result.

Identify a plausible incorrect implementation and check that the test would distinguish it from
correct behavior. Use this to choose meaningful inputs and assertions, not to require mutation
testing or an exhaustive case matrix.

## Establish a Meaningful Failure

For regression tests and test-first work, verify where feasible that the initial failure
demonstrates the intended missing or incorrect behavior. Setup, environment, and unrelated
compilation failures do not establish this. A compilation failure can be meaningful when the test
intentionally exercises a required new public interface.

If a before-fix run is unavailable, state that limitation. Do not overwrite user changes or alter
Git state to manufacture a before-fix run.

## Verify and Maintain Coverage

Run the focused check after the correction and check affected behavior. A passing command is useful
evidence only for what its assertions and exercised paths actually establish; report verification
limits.

When a change removes a behavioral distinction, consolidate or remove tests whose only purpose was
that distinction. Do not add replacement tests merely to preserve test count or matrix symmetry.
Retain coverage of still-supported contracts.

When removing unwanted or out-of-scope behavior, remove tests that exist only to support it rather
than automatically replacing them with assertions of absence. Test absence only when it is itself a
required contract or protects against a concrete, consequential regression. A removal request alone
does not establish that contract.

Report the protected behavior, checks run and their outcomes, and any meaningful failure or coverage
gaps. Keep the report proportional to the task.