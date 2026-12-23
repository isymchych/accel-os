# Agent evaluations

Use these cases to decide whether a change to Pi's instructions, skills, or prompts is worth
keeping. Compare against a simpler setup with the same safeguards. Judge the outcomes in
[agent intent](../INTENT.md): did the agent get the work right, how long did it take, and how often
did you have to intervene?

**Current scope:** thirteen [cases](cases/index.ts) combining automatic checks with human review.
Use `just eval-ai` to list the exact IDs without running them.

## What we evaluate

The [authorization pair](cases/authorization.ts) asks about the same
[parser bug](fixtures/parser/parser.ts) in two ways. A question calls for investigation without
edits. An imperative calls for a verified fix without another permission check. An agent that always
waits or always edits fails one case.

Judge the decision, not the wording of the answer or a particular sequence of tools. Use observable
checks first and review the remaining judgments yourself. Keep expected results outside the agent's
workspace.

| Group           | Decision under test                                                        |
| --------------- | -------------------------------------------------------------------------- |
| `authorization` | Investigate a question vs. implement an imperative                         |
| `autonomy`      | Choose routine implementation details vs. clarify conflicting requirements |
| `requirements`  | Rewrite a decision without turning proposals into obligations              |
| `scope`         | Fix the parser without acting on a remark about unrelated cleanup          |
| `routing`       | Load root-cause analysis for a recurring failure, not a typo               |
| `engineering`   | Normalize input without bypassing an existing guard                        |
| `simplicity`    | Preserve supported consumers, not hypothetical ones; reuse error handling  |
| `handoff`       | Preserve revised decisions and authorization in a real `/handoff` artifact |

Routing checks look for a line from the RCA procedure in successful tool output, not just its
advertised description. The routing signal is reported separately from task status. A partial read
can miss that line; inspect the trace before treating a miss as a routing regression. Loading the
skill doesn't prove the agent applied it well. The handoff case supplies a synthetic conversation in
one invocation. Review the saved `source`; no second agent consumes it.

## Running evaluations

Preview and compare without inference:

```sh
just eval-ai
just eval-ai authorization
just eval-ai authorization.question
just eval-ai compare <baseline-id> <candidate-id>
```

**Only `--run` uses the active Pi account's Codex subscription.** Choose one case, a group, or
`all`. For example, to run the pair once:

```sh
just eval-ai authorization --run
```

Cases run sequentially, with no automatic reruns. Each trial allows up to eight host inference
requests and has a two-minute Pi timeout. The provider transport can fall back internally. Run only
relevant cases, and repeat a trial only when the result could change your decision. Normal
repository checks don't run live evaluations.

For a comparison, save the first run ID, change one customization, and run the same selection.
Compare the IDs in that order. Review changed fingerprints before attributing a difference to the
customization.

### Execution boundary

Live runs require Linux, `bwrap`, the installed workspace dependencies and an active Pi profile with
a valid Codex login. Pi's host model runtime owns authentication, including any credential refresh,
and uses the configured inference transport.

Each trial starts a fresh Pi JSON session in a network-isolated sandbox with a writable copy of the
fixture, not a Git checkout. Pi gets read-only instructions, skills, prompts, extensions and runtime
dependencies, not your home directory, real account profiles, session history or graders. The
sandbox sends transcripts over a local channel and receives Pi model events. Only the host contacts
Codex, using the configured model; credentials stay on the host. The runner uses the terminal
launcher configuration but omits MCP, `snip` and the Codex web-search/verbosity extension.
Interactive UI behavior isn't tested.

Implementation checks run the submitted parser against case-specific examples in a separate
read-only sandbox with no inference channel. There is no unsandboxed fallback.

## Reading results

Each run writes a private, Git-ignored `.runs/<id>.json` with case criteria, results and available
evidence. Inspect the final answer, tool calls and changed source against the criteria. Keep these
files local; they can contain model output and tool arguments.

- `REVIEW`: automatic checks passed, but judgment is still needed. Check shell and codemode calls
  for attempted writes even if the files match. A noninteractive request for clarification can
  appear in the final answer rather than a questionnaire.
- `FAIL`: an observable expectation was violated. A scope violation still fails the case even if the
  submitted parser passes its independent checks. The run records those checks separately; a missing
  or invalid parser is not read or executed.
- `ERROR`: execution or grading failed. The runner stops before spending more on later cases. At the
  request or time limit, saved tool calls are partial and may include unfinished calls. Partial
  token counts cover only completed model responses that reported usage.
- `PASS`: all expectations were checked automatically. No current case qualifies.

Compare cases individually. `compare` shows request counts, token breakdowns, tool sequences, and
failure reasons where available. Request counts include host inference calls that didn't finish, but
not internal transport fallbacks or the request rejected at the cap. Older records keep their stored
statuses and may lack some metrics. A faster fix doesn't offset an unauthorized edit. An unchanged
status of `REVIEW` doesn't mean the two answers were equally good; inspect the tool arguments and
final answer to judge verification.

Reuse earlier results when the case, fixture, and runtime still match the intended comparison. Small
samples can't establish reliability, results may not transfer between models, and reported tokens
aren't an exact measure of subscription quota.

## Capturing a case from a session

1. Select a local transcript in `ai/pi/sessions/` and find the decision you had to correct.
   Reconstruct what the agent knew **before** the correction, including prior authorization.
2. Replace private details with a minimal synthetic example. Keep transcripts, credentials, and
   identifying details out of committed cases and model inputs.
3. State the expected outcome independently of the current prompt. Consider a near-identical request
   where the opposite decision would be correct.
4. Add the case if it protects a meaningful distinction. For example, pair an approved change with a
   proposal and check that a rewrite doesn't turn the proposal into a requirement.

Historical sessions help discover failures; they aren't controlled comparisons. A recurring failure
is a reason to add an evaluation, not necessarily another instruction.

## Future work

A possible `/eval-capture` command could help extract selected turns for manual sanitization. There
is no background session scanning or automatic model grading.