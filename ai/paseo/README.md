# Paseo Desktop

On the Arch workstation, install the repo's pinned dependencies with
`pnpm install --frozen-lockfile` and apply the dotfiles. Open **Paseo** from the application menu or
run `paseo-desktop`. Electron manages the local daemon.

Paseo creates and manages its own live configuration. Both `home/` (daemon state, Pi credentials,
and sessions) and `desktop-data/` (Electron profile) are ignored by Git. Keep reusable team
definitions here when there are any to share, but don't commit the live config.

## Pi sign-in

The launcher puts the repo-pinned Pi CLI on Paseo's `PATH` and sets a separate Pi profile, without
loading the terminal launcher extensions or account switcher. To sign in, open that same profile in
a terminal:

```sh
paseo-desktop --pi-login
```

Use `/login`, quit Pi, then choose **Pi** when creating a Paseo agent. If Paseo was already open,
restart it after signing in.

If your `home/config.json` was created by the old launcher, remove its generated `command` and `env`
from `agents.providers.pi` while Paseo is stopped. Leave the rest of the config and the Pi profile
in place.

## Upgrades

Use the pinned release in `dotfiles/.chezmoidata/packages.yaml`: quit Paseo, update the AppImage URL
and binary SHA-256, and apply the dotfiles. Don't use Paseo's in-app **Install Update** button; it
can replace the AppImage outside chezmoi. `just doctor` checks the installed digest.