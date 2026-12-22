# Agent workspace

## Vision

I want a place to work with agents. Chat is useful when I know what I want to ask. When I come back
after an hour away, my first questions are different:

- What changed while I was gone?
- Which decisions need me, and what can keep going without me?
- Where can I inspect the work, try it myself, or change its direction?

I'd judge a workspace by how easily I can answer those questions without rereading every
conversation. These are personal design notes, not a roadmap.

## Mental model

- **Agent:** the execution backend that can act on my behalf.
- **Session:** the durable conversation, including the commands and results that give it context.
- **Workspace:** a device and a project folder. This is where I can open the files, run the code,
  and work alongside the agent.
- **Interface:** a replaceable way to observe and direct the work.
- **Sync:** optional coordination between machines.

For example, I might start a task from my phone, have an agent work on my desktop, then open the
same checkout in Emacs. The phone is where I gave the instruction. The desktop is where I need to
look if I want to see what the agent actually did.

## Human-agent interaction

**Revise part of an answer.** Often I like the plan except for one paragraph. I'd like to select
that paragraph, explain my objection, and see a proposed edit in place. A diff would let me check
that the parts we agreed on stayed intact. If we keep iterating, when does the plan deserve a file
of its own?

**Ask a question on the side.** What does this shell pipeline do? Why is that flag there? Open an
explanation next to the command. I can learn something without interrupting the task or adding a
detour to the agent's working context. If the explanation exposes a mistake, I can bring it back
into the main conversation.

**Explore a different path.** Show me the point where we chose an approach. Let me try another from
there while the original work continues. A history tree could show what each branch knew at the
split. A separate checkout might be necessary too: forking a conversation doesn't fork files.

**Review by intent.** Start with the changes that matter and let me follow the reasoning into the
diff. Distinguish a question ("Why here?"), a comment ("This is subtle"), and a change request
("Move this check to the caller"). Only the last one asks the agent to edit code.

**Inspect the live system.** I like the idea of an Emacs-like environment where I can inspect the
system I'm using. Which instructions did this agent load? What tools can it call? What's queued?
Maybe chat itself is the REPL, if the agent has tools to inspect the actual running state.

## Distributed execution

Imagine a **constellation** view of the agents I can reach, where they're working, and which ones
need my attention. It would include agents I started directly on another machine as well as ones I
dispatched from here.

Two situations pull the design in different directions:

- **Maintain another machine.** The machine itself matters. I want the agent to see its real
  configuration, diagnose a problem, and make a change I can inspect there.
- **Try an implementation.** A disposable environment might be preferable. I want to inspect the
  result in my own editor and keep the useful changes without keeping the machine.

The interesting question is what has to survive when I disconnect, suspend the environment, or throw
it away. A transcript alone won't give me an uncommitted change.

## Lessons from building Pagoda

**A session can outlive its execution.** Saved history lets me pick up the conversation after a
crash. It doesn't tell me whether an interrupted command changed anything before it stopped.
Reopening history in another interface also doesn't imply the same tools or permissions.

**One writer can serve many views.** Multiple clients could follow the same live session without
each running an agent against the same history file. Drafts and selections belonged to each view.
Commands stayed attached to their original session: switching to B while confirming Stop for A
couldn't redirect the cancellation to B.

**Sending, acceptance, and completion are separate events.** An accepted prompt might be queued. A
tool might fail and the agent might recover. Even the end of a response could precede a retry.
Likewise, requesting a stop wasn't proof that work had stopped.

**A lost connection leaves an unknown outcome.** If the connection dropped just after Send, the
agent might already be acting on the request. Keeping the draft and fetching fresh state on
reconnect was safer than automatically sending it again.

**The interface and the tools have different security boundaries.** Protecting the client from
untrusted output didn't restrict what a shell command could read or write. The working directory was
a starting point, not a sandbox.

## Open questions

- Should a remote agent be "hands" for a coordinator or "brain and hands" with its own judgment?
  What decisions can it still make when the coordinator disconnects?
- Where should long-lived context live if individual agents and machines are disposable?
- When two agents and I work on one feature, what do we want to share immediately, and what should
  stay isolated until review?
- Which events deserve an interruption, and which can wait until I come back?

## Inspiration

Things to revisit, grouped by the question that drew me to them:

- How could review comments convey intent? [Gavel](https://github.com/photostructure/gavel) and
  [Plannotator](https://github.com/backnotprop/plannotator).
- How might diffs and files fit alongside a conversation? [Orca](https://github.com/stablyai/orca)
  and [difit](https://github.com/yoshiko-pg/difit).
- What could stay alive independently of the interface? [Paseo](https://paseo.sh) and
  [durable-pi](https://github.com/disler/durable-pi).