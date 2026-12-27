# Pi Roam

I want Roam to be my everyday workspace and terminal Pi to stay useful on its own. The question from
[Agent workspace](../docs/agent-workspace.md) I care about most: after an hour away, can I tell what
changed, what needs me, and where to pick up the work without rereading every chat?

## How I want to use it

Keep live configuration and private runtime data here, without chezmoi or a second copy to sync.
Change preferences in Roam and keep using them. Roam stores those choices separately from the
configuration files it reads. Git can track hand-written defaults and plugins, but restoring my UI
preferences takes a backup of the private data, not just a checkout.

Try Roam's built-ins before porting terminal Pi extensions. I don't need the `context` extension or
account switching in Roam. Defer `srcwalk-cli` until I've used the native tools on real tasks.

## Run on Arch and Sway

Run `pnpm install --frozen-lockfile` at the repository root. Apply the `roam` shim and **Pi Roam**
desktop entry through chezmoi, or run `pnpm --filter @accel-os/roam run roam` directly. Chromium is
already in the desktop package inventory.

`roam` starts the local server if needed and opens a Chromium app window. Closing the window doesn't
stop running sessions. Use `roam status`, `roam stop`, or `roam restart` to manage the server. Other
arguments are passed to the upstream CLI. There's no autostart.

The first launch signs in to the local workspace in Roam's dedicated Chromium profile. Later
launches reuse that profile. If you sign out or the session expires, run `roam login` to sign in
again in the app window. After local sign-in, add your model provider in Roam (for example, OpenAI
Codex). Provider sign-in is separate from both local Roam sign-in and terminal Pi.

### Shared agent resources

Roam reads workstation instructions, skills, and prompt templates from `~/.config/pi/` even when the
server uses a different directory. Set up these links once, leaving any existing files or links in
place:

```sh
mkdir -p "$HOME/.config/pi"
ln -sT "$ACCEL_OS/ai/SYSTEM.md" "$HOME/.config/pi/AGENTS.md"
ln -sT "$ACCEL_OS/ai/skills" "$HOME/.config/pi/skills"
ln -sT "$ACCEL_OS/ai/prompts" "$HOME/.config/pi/prompts"
```

Roam adds those instructions to its own prompt and loads project `AGENTS.md` files as usual. Both
launchers select `ai/gitconfig` for plain Git output while retaining the machine's shared Git
defaults. The terminal Pi MCP file isn't linked: its server uses variable expansion in `PATH` that
Roam doesn't support.

### Quota plugin

`plugins/quota/` adds a ring to the rail's foot showing how much of the OpenAI Codex allowance is
left; see its [README](plugins/quota/README.md). Roam keeps the list of plugin sources in its
private data, so register the folder once per instance:

```sh
roam plugin install "$ACCEL_OS/ai/roam/plugins/quota" --yes
```

After editing the plugin, run `roam apply` to rebuild it in the running server.

### Update and recover

The launcher uses `--dir` to keep the instance in `runtime/instance/`; `roam paths` shows where Roam
writes. Edit any Roam file configuration there, not through chezmoi. Use the UI for preferences,
which Roam saves in its own store.

Before updating the pinned dependency, close the Chromium app and run `roam stop`. Make a private
local backup of the whole `runtime/` directory, including hidden siblings of `instance/` that hold
vault keys. Then update the dependency and lockfile and check the upstream release notes for any
migration. To restore a snapshot, stop Roam and close Chromium, keep the current directory aside,
and restore the snapshot to the same path with permissions intact. Use the Roam version that made
the snapshot. Don't commit or share the backup.

## Ideas to explore

These are possibilities, not a roadmap.

- **Personal workbench.** Start with Roam's Inbox. When I come back, can I distinguish decisions
  blocking work from results ready for review? I'd like to jump from either to the relevant session,
  diff, or running application. A "since I left" view could cover work that finished without asking
  me a question.
- **Findings inbox.** An agent spots an unrelated bug. Instead of fixing it or burying it in a
  transcript, it leaves a finding with the evidence, a suggested next step, and a link to the
  originating project and session. I can dismiss it or start a separate investigation. Reporting a
  finding doesn't authorize the follow-up.
- **Reusable research context.** Mark the point where we understand a problem. Explore two
  approaches from there, then let an implementer and a reviewer start from the same research without
  inheriting each other's conclusions. What can Roam actually branch, and when do I also need a
  separate checkout?
- **Personal applications.** Try a research notebook or engineering decision journal that I can edit
  directly and agents can work with through tools. Other candidates: interactive architecture
  diagrams, workstation maintenance, and scheduled investigations.