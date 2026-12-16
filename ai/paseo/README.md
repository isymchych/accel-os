# Paseo Desktop

On the Arch workstation, install the repo's pinned dependencies with
`pnpm install --frozen-lockfile` and apply the dotfiles. Open **Paseo** from the application menu or
run `paseo-desktop`. Electron manages the local daemon.

Paseo creates and manages its own live configuration. Both `home/` (daemon state and settings) and
`desktop-data/` (Electron profile) are ignored by Git. Keep reusable team definitions here when
there are any to share, but don't commit the live config.

## Pi configuration and sign-in

The launcher puts the repo-pinned Pi CLI on Paseo's `PATH`. RPC sessions load the shared coding
preset, instructions, skills, prompts, models, and MCP configuration without the terminal-only
extensions or account switcher. Project extension discovery remains enabled. Structured
clarifications use Paseo's question cards, one question at a time.

Sign into accounts with `ai account`. In `home/config.json`, configure a named entry under
`agents.providers` for each account, with `extends: "pi"` and `env.PI_CODING_AGENT_DIR` set to that
account's absolute profile path under `ai/pi/profiles/`. Disable the plain `pi` entry if using only
named profiles. Choose an account when creating a Paseo agent; switching accounts in terminal Pi
doesn't change the named Paseo entries.

Both interfaces use `ai/pi/sessions` for Pi history and share `ai/pi/settings.json`. Paseo keeps its
own app metadata. Existing account profiles should not link their `extensions` directory to the
repo's bundle: both launchers load their repo presets explicitly.

## Upgrades

Use the pinned release in `dotfiles/.chezmoidata/packages.yaml`: quit Paseo, update the AppImage URL
and binary SHA-256, and apply the dotfiles. Don't use Paseo's in-app **Install Update** button; it
can replace the AppImage outside chezmoi. `just doctor` checks the installed digest.