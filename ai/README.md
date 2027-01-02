# TODO

- review from DDD point of view
- Pipeline / Workflow tool / Chain of subagent calls - Directed Acyclic Graph, human in the loop
  confirmation
  - https://github.com/nicobailon/pi-subagents
  - https://github.com/ruizrica/agent-pi
  - https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-workflow
- ai account should use gnome-keyring; don't store secrets on disk; same for ssh; check browsers &
  so on; build "system"
- /side (codex) or /btw (pi, claude)
- double-esc to stop streaming response
- /preview should validate mermaid? or add an agent tool to validate mermaid
- SOUL.md USER.md MEMORY.md AGENTS.md - like in https://github.com/deathbyknowledge/gsv
  - SOUL.md like in https://hermes-agent.nousresearch.com/docs/user-guide/features/personality
- EARS specifications
- personal memory system https://ericmjl.github.io/blog/2026/6/16/my-coding-agent-learned-a-lesson/
- observational memory - extract atomic observations, later offload/consolidate them into markdown
  docs
- prompt snippets - to insert snippets into prompts
- subagents that may communicate with each other (child asks questions to parent), also they are
  panes in tmux
- pi-extensible-workflows
- script/skill to draw DB diagrams i.e. in drawio? or graphviz
- **prevent agent from inventing requirements**
- my local mb-... scripts should have logs/traces; Effect? cli, telemetry; configure accel-os
  telemetry sink
- pi-vcc
- > I have a thing called Memento (https://rcarmo.github.io/projects/memento) that all my agents use
  > to share skills and some cross-project notes, but in general most project-related context lives
  > on SQLite someplace with some FTS.
- voice/audio: open source whisper STT & kokoro TTS
- memory tool - sqlite? jsonl? search?
  - 2 md files: append-only memory-log.md and memory-current.md; dreaming - collect info from
    sessions into memory-log, then from memory-log into memory-current
  - how to capture product/project/domain -specific memory?
- instead of git diff, ask to show architecture & behaviour diff
- give agents a tool for starting, stopping & tracking long running processes
- chat/agent communication tool/message board - for team
  - markdown? sqlite? jsonl?
  - <https://github.com/vercel/board>

- pi-roam plugins
  - pi-gondolin
  - <https://github.com/dinhtungdu/pi-roam-plugins>
  - <https://github.com/isagi-y0ichi/pi-notes>

? how codex @visualize skill works? ? "provide irrefutable proof that this things works"

add to sysprompt:

> "use subagents to parallellize or manage context"

> For all coding tasks use your judgement to decide an appropriate lower power model and run that in
> a subagent

- local db skill should allow query on stdin
- read and write tools should expose (short) hash of files, to optimize re-read

- based on https://github.com/can1357/oh-my-pi
- AST tools: ast_grep and ast_edit for syntax-aware code search and codemods via ast-grep
  https://github.com/code-yeongyu/pi-ast-grep/tree/main
- LSP?
- thinking level https://github.com/sids/pi-extensions/tree/main/prompt-thinking
- pi tool for executing code - like context-mode has
- security review prompt
- ideas from https://pi.dev/packages/pi-web-access

- create a tool (compress? branch? rewind?) for agent to optionally call to compress recent
  low-information messages (i.e. tool calls) with a dense summary (kind of compaction?)
  - only up to latest user message? or more - with user confirmation?
  - what about cache reuse?
  - pi-boomerang
  - https://github.com/gopherbone/al-jaffee
  - oh-my-pi checkpoint/rewind tools
  - https://www.youtube.com/watch?v=3b0U4_02bAE

DESIGN/BRAINSTORM (build PRD/SPEC/roadmap) -> ARCHITECTURE -> PROGRAM DESIGN -> PLAN -> EXECUTE

- codemods

# AI

- memento - extract valuable patterns
- PLAN - divide into spec/plan; define template for saving complete plan with all context & details
  so that other coding agent can pick a task and work on it
  - research
  - Create a detailed implementation plan with file paths and code references
- do a architecture critique/code cleanup pass - a SKILL?
  - remove redundant code, unnecessary abstractions, code that doesn't match style/design
    preferences
  - tech debt, potential improvements for clarity or simplicity, maintenance
- ask for architecture diagrams (mermaid)
- one of the most valuable abstractions in future codebases may not be a package installed from npm,
  but a small internal layer built specifically for the product on top of stable primitives

I would like to review the following points on the current PR (this branch vs main). Spawn one agent
per point, wait for all of them, and summarize the result for each point.

1. Security issue
2. Code quality
3. Bugs
4. Race
5. Test flakiness
6. Maintainability of the code

# Design

Data flow State transitions Failure cases Boundaries

# Debug Mode:

Generates multiple hypotheses about what could be wrong Instruments your code with logging
statements Asks you to reproduce the bug while collecting runtime data Analyzes actual behavior to
pinpoint the root cause Makes targeted fixes based on evidence

# mb-spotify

- ai to manage my playlists
- i may do manual tweaks to playlists - i.e. if i removed song from playlist-don't add it there
  again

# PRINCIPLES

- pragmatic
- human-in-the-loop
- digital exoskeleton - to amplify user capabilities
- mutual amplification, not delegation

# USEFUL PATTERNS / IDEAS

- "distill"/"compress"/"high signal"
- ~~human-in-the-loop~~ **better?** agent-in-the-loop
- Critic(/Verifier) pass; argue against itself
- **build pipelines** even if the end result is an AGENTS.md or SKILL.md - keep "source doc" -> ask
  agent to build a skill based on it -> improve/compress/"distill"
- (self)-checklists; approval gates
- scoring rubrics
- iterate on high-level plan first, before generating comprehensive plan file
- decisions must be documented - ADR
- error log
- red/green TDD
- require evidence
- Spec-driven development
- AI-first company
- Folding context - is an iterative diverge→converge workflow where you run parallel LLM
  explorations, compress each into durable notes, then clear and re-inject those summaries to
  synthesize higher-quality reasoning and decisions. "progressive disclosure"
- "semantic zoom" - explain things with multiple detailisation levels: ELI5 etc.
- refactor: Pilot change + rollout
- avoid negative framing
- provide examples instead of complicated instructions
- cognitive offloading vs cognitive surrender
- Ask for the smallest change. Ask what can be deleted. Ask whether an abstraction is earning its
  keep. Ask for invariants, coupling points, and cognitive load. Ask for a second pass that removes
  cleverness.
- Can we make requirements less stupid? what alternative approaches that unlocks?
- Intent ledger - ADRs, document "why"/reason not "what" or "how"
- intent engineering -> context engineering -> prompt engineering

- Read the code first, then write a repo walkthrough that follows execution order from entry point
  to outcomes, interleaving detailed explanations with small, exact source excerpts that ground each
  step.
- setup project constitution (standards, principles) in AGENTS.md - check/use Github speckit
- Keep lots of small proof-of-concept repos (often “just enough code” to demonstrate a technique).
  With agents that can search and fetch code, you can point them at your own repos/examples (or even
  have them clone them) and say “build X using patterns from Y,” meaning you only need to figure out
  a trick once—then reuse it forever.
- Put the rationale where the agent can read it, especially for decisions that would be expensive to
  get wrong.
- prompts/skills/docs shouldn't be unnecessarily rigid; avoid forced limitations (i.e. 'provide 2-3
  options')
- > The most effective AI-assisted learning relies on established learning science: retrieval
  > practice, spaced repetition, testing, desirable difficulty, Socratic questioning, and teaching
  > concepts back in your own words. AI’s advantage is that it can personalize these techniques
  > cheaply and continuously for an individual learner.
- keep INTENT.md with human input, then generate artifacts based on it
- frontend dev: Reusable behavior, algorithms, protocols, and complex functionality retain strong
  value. Reusable UI structure and styling may increasingly be generated and customized rather than
  consumed through rigid component APIs.
- **Choose the least autonomous architecture that works.** Prefer deterministic code or workflows
  when steps are predictable. Agents are justified when the path is unknown, outcomes are
  verifiable, errors are recoverable, and the value outweighs cost and latency.

# AI ENGINEERING

- <https://github.com/keyuchen21/agentic-engineering-handbook>
- self-healing systems
  - agents succeed at long tasks not by avoiding every mistake, but by detecting and repairing
    mistakes through feedback.
- AI inbox/outbox;
  - human approval - async, not blocker.
  - inbox for "agent findings" - issues/opportunities (with next steps) etc. Bugs, risks and ideas
    the agent noticed outside the task it's working on.
- plan
- timers/schedule;
- agent 2 agent communication;
- Human needs a personal always-on agent
- paseo-like agent coordination/workflows BUT COORDINATOR SHOULD BE ABLE TO MANIPULATE AGENT
  CONTEXT - build their context
  - "find out how this feature works" - then rememeber this message/context id; then may ask
    questions and rollback to that context id
  - build context with smart model, rememeber point & switch to dumber and implement, then switch
    back to point & smart model & validate work

- Memory
  - instructions, preferences, track progress
  - quality: Preventing contradictions, stale instructions, and unbounded memory growth requires
    explicit mechanisms.
- subagent to run build/tests/lints/typechecks and analyze failures (RCA?) and provide summary back

# USEFUL QUESTIONS

- what are pain points of ...?
- why? what are the tradeoffs?
- approaches, best practices, conventions?
- what is better question
- Explain this change at 3 levels:
  1. High-level intent
  2. Data-flow level
  3. Edge-case reasoning
- Is this idiomatic?
- Is the doc coherent?
- check if we can improve boundaries
- Discuss options for doing ...

# Failure modes

- AI follows requirements instead of challenging them. Coding agents typically prioritize fulfilling
  requirements, security, and backward compatibility. This can produce:
  - Unnecessary complexity.
  - Performance bottlenecks.
  - Redundant database tables and duplicated logic.
  - Excessive backward compatibility.
  - Architectures that are technically valid but inappropriate for the product.
- helpful overreach

# Getting started with AI coding agents

- Stanford CS146S course
- Bad metrics https://third-bit.com/2026/05/20/twelve-ways-to-be-wrong/
- Focus on judgment, critique, and collaboration, not “generate code” first - ask questions
- The key is providing detailed context
- ЛЛМки ліняться, потрібно бути уважним - "збережи ВСЮ інформацію"
- у ЛЛМом буває ще й "лінивий настрій"
- деякі ЛЛМки "тупіють" із часом (місяці); всі ЛЛМки тупіють із заповненням контексту
- ЛЛМки бувають "занадто" розумні - деколи краще брати low модельку для рефакторинга чи дрібних
  змін, high моделі краще роблять e2e фічі
- ЛЛМка - дебагай падіння github actions
- ad-hoc scripts, skills
- можна задавати питання - How does logging work in this project?" Explain the code
- Planner–Executor Pattern:
  - also Critic: “Review the result and confirm if it meets the plan. If not, explain the
    discrepancy and propose a fix.”
  - TDD - feedback loop
- iterate, polish - both the plan and the code
- semports - semantic ports
- **Intent Debt** is the missing or decayed record of why a system is built the way it is: goals,
  constraints, tradeoffs, rejected alternatives, and rationale.
- **Cognitive Debt** - before writing code was slow, now understanding code is slow -> document
  rationale, comprehension is first-class eng task
  - https://addyosmani.com/blog/dont-outsource-learning/
- https://addyosmani.com/blog/agentic-engineering/
- https://cursor.com/blog/agent-best-practices
- > In a system where agent throughput far exceeds human attention, corrections are cheap, and
  > waiting is expensive.
- > Codex replicates patterns that already exist in the repository—even uneven or suboptimal ones ->
  > regular "garbage collection" / code cleanup tasks by codex, based on "golden rules"
- > Our most difficult challenges now center on **designing environments, feedback loops, and
  > control systems** that help agents accomplish our goal: build and maintain complex, reliable
  > software at scale.
- > The further away a topic is from your expertise, the smarter an AI will sound
- > agents optimize code for surface plausibility, not semantic correctness

- > The problem is that your private AI-assisted research might indirectly improve future models
  > that can then compete with you, even if nobody ever directly reads or copies your work.

## Software Engineering changes

- **Engineers increasingly focus on architecture and constraints**, while agents implement the code.
- **Agents need architectural supervision**. They sometimes introduce inefficient algorithms or
  unnecessary defensive complexity.
- **Reviews shift from individual lines toward intent and invariants.**
- **More extensive testing becomes practical**, including hermetic simulations and fuzzing.
- **AI-assisted operations**: Dedicated monitoring agents continuously examine telemetry and logs
  for anomalies.
- As generating software becomes cheaper, designing the environments, constraints, security
  boundaries and control mechanisms within which autonomous agents operate becomes increasingly
  important. This makes distributed systems, operating systems, security, infrastructure and systems
  architecture particularly relevant engineering disciplines.

### The developer's new responsibilities

Traditional focus -> AI-era focus

- Implementing deterministic logic -> Governing autonomous behavior
- Debugging execution -> Tracing autonomous decisions
- Implement features -> Decide how features should work
- Write code -> Define architectural constraints
- Design database tables -> Evaluate data models and trade-offs
- Fix implementation bugs -> Identify architectural problems
- Follow requirements -> Challenge unnecessary requirements
- Review colleagues' code -> Review AI-generated implementations

### Developers must balance

- Performance vs. security.
- Simplicity vs. flexibility.
- Maintainability vs. backward compatibility.
- Development speed vs. scalability.
- Product requirements vs. infrastructure costs.

## MCPs

- [Serena MCP](https://github.com/oraios/serena) - use LSP servers
- [Playwright MCP](https://github.com/microsoft/playwright-mcp) - browser control & automation
- [Perplexity MCP](https://github.com/perplexityai/modelcontextprotocol) - search & research using
  Perplexity

## Docs

- [Agent policy](SYSTEM.md) — operational defaults.
- [Agent intent](INTENT.md) — preferences and rationale behind agent guidance.
- [Engineering intent](ENGINEERING_INTENT.md) — engineering preferences and tradeoffs.
- [Agent workspace](docs/agent-workspace.md) — interaction ideas and lessons from Pagoda.
- [Prompting and Memory](docs/prompting_and_memory.md)

## Skills

- <https://github.com/mattpocock/skills>
- <https://github.com/obra/superpowers>
- TODO <https://github.com/addyosmani/agent-skills>
- <https://github.com/humanlayer/skills>
- <https://github.com/danyuchn/asd-ste100-skill>
- <https://github.com/ibelick/skills>
- TODO <https://github.com/janestreet/agent_skills/blob/master/socratic-tutor/SKILL.md>

## Semantic code navigation / index

- <https://github.com/jahala/tilth>
- <https://github.com/ind-igo/cx>
- <https://github.com/sting8k/srcwalk>
- <https://github.com/defendend/Claude-ast-index-search>
- <https://github.com/aeroxy/ast-bro>

## CLI output compressors

- <https://github.com/edouard-claude/snip>
- <https://github.com/mpecan/tokf>
- <https://github.com/AgusRdz/chop>
- <https://github.com/rtk-ai/rtk>

## AI runtimes

- <https://github.com/emotionscientific/verlet-kernel>
- <https://github.com/everruns/everruns>

## AI Sandboxes

Why not containers:

> Because containers don't use Seccomp and Landlock and check filesystem/network calls against an
> externally applied policy along w/injecting credentials where needed as a man-in-the-middle, thus
> keeping the secrets out of reach from the LLM

- <https://github.com/everruns/bashkit>
- <https://github.com/perplexityai/SPACE>
- <https://github.com/anthropics/sandbox-runtime>
- <https://github.com/lima-vm/lima>
- <https://github.com/earendil-works/gondolin>
- <https://github.com/NVIDIA/OpenShell>
- bubblewrap?

## Design skills

- <https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md>
- <https://github.com/addyosmani/agent-skills/blob/main/skills/frontend-ui-engineering/SKILL.md>
- <https://github.com/pbakaus/impeccable>
- <https://github.com/nextlevelbuilder/ui-ux-pro-max-skill>
- <https://github.com/LeoStehlik/no-slop-ui>

## Browsers

- Testing ai browser tools <https://x.com/mvanhorn/status/2125973765104566675>
- <https://github.com/anomalyco/browse>
- [Chrome dev tools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)

## Other

- <https://github.com/vercel-labs/agent-browser> - browser controlled from CLI for agents
- <https://github.com/HazAT/ultimate> - pi-durable-based AI workspace
- <https://github.com/amosblomqvist/learnharness> - harness for learning
- <https://github.com/baarai/artex> - pentest harness
- <https://github.com/KeygraphHQ/shannon> - pentest harness