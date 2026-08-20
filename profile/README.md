# `tui` profile — `deepseek` interactive terminal

A Claude Code / Codex-style **command-line REPL** for
[`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh) (rc.7).
This directory is the **`tui` profile** — a composition that layers
`@deepseek-ai/dsh-base` with two Cordis plugins (`lib/tui-startup.js`,
`lib/tui-runner.js`) to turn the coding agent into an interactive terminal REPL.
No browser/HTTP layer.

Install it via the npm package (provides the `deepseek` command):

```powershell
npm install -g dsh-tui-easy
deepseek
```

## Usage

```powershell
deepseek                    # new interactive session
deepseek -c                 # continue the most recent session
deepseek -r                 # pick a recent session to continue
deepseek -r <id>            # continue a persisted session
deepseek --list             # list persisted sessions
deepseek --help             # app help
deepseek --version          # installed version
deepseek update             # force-upgrade the harness now
```

### Slash commands

Type these at the `❯` prompt:

| Command        | Effect                                          |
|----------------|-------------------------------------------------|
| `/help`        | list commands                                   |
| `/model`       | list models; `/model <id>` switches             |
| `/key`         | show the API key; `/key set <key>` / `/key unset` |
| `/sessions`    | list persisted sessions                         |
| `/resume <id>` | continue another session                        |
| `/compact`     | summarize older context                         |
| `/cost`        | token usage estimate                            |
| `/permissions` | view/switch permission preset                   |
| `/thinking`    | toggle reasoning (thinking) display             |
| `/theme`       | pick a color theme (interactive) or `/theme <name>` |
| `/status`      | show session id, event count, and status        |
| `/clear`       | start a fresh session                           |
| `/quit`        | exit (also `/exit` or Ctrl+D)                   |

Scripted/CI use works too — pipe stdin, and answers are plain text with no ANSI
colors:

```powershell
"Summarize this repo" | deepseek
```

## Color theme

`/theme` opens an interactive picker (↑/↓ move, Enter choose, q/Esc cancel);
`/theme <name>` switches directly. Three built-in themes:

| Theme   | Effect                                                      |
|---------|-------------------------------------------------------------|
| `dark`  | default — green accent, bold/dim on (SGR 32/33/36/31)       |
| `light` | blue accent (34), same yellow/cyan/red, bold/dim on         |
| `plain` | no colors, no bold/dim — for scripts / restricted terminals |

Default is `dark`; override with the `DEEPSEEK_TUI_THEME` environment variable.
Colors are stripped automatically when stdout is not a TTY.

## Default model

The default model is **`deepseek-v4-pro`** (provider `deepseek-official`,
reasoning `high`), from your saved selection in `%DSH_HOME%\settings.yaml`:

```yaml
agent-default-model:
  provider: deepseek-official
  model: deepseek-v4-pro
  reasoningEffort: high
```

To switch models, edit that file (or use the Web app's Models page); the next
`deepseek` launch picks it up.

## Auto-update

`deepseek` keeps the harness engine up to date automatically:

- On launch it checks the registry for a newer `@deepseek-ai/dsh` (throttled to
  once per 12 hours; a plain HTTPS request, so it never delays startup or
  touches stdin).
- When a newer version exists it runs `npm install -g @deepseek-ai/dsh@latest`
  and re-syncs this profile's plugin dependencies to the matching versions.
- `deepseek update` forces the same upgrade immediately.

Controls (environment variables):

| Variable                         | Effect                              |
|----------------------------------|-------------------------------------|
| `DEEPSEEK_AUTO_UPDATE=0`         | disable the automatic check         |
| `DEEPSEEK_UPDATE_INTERVAL_HOURS` | override the 12-hour check throttle |

## Layout

**Source (this repo):**

| Path                 | Purpose                                             |
|----------------------|-----------------------------------------------------|
| `package.json`       | `dsh.profile.bundles: ["@deepseek-ai/dsh-base"]` + plugin deps |
| `cordis.patch.yml`   | persona, HMR off, tools mode, and the plugin rows   |
| `lib/tui-startup.js` | parses `-r/--resume`, `-c/--continue`, `-l/--list`, `-h/--help` |
| `lib/tui-editor.js`  | multi-line line editor (raw stdin, bracketed paste) |
| `lib/tui-runner.js`  | interactive driver (Agent, REPL, tool activity)     |

**Installed (after `npm i -g dsh-tui-easy` + first `deepseek` run):**

- Launcher → your npm prefix (`deepseek` shim + `node_modules/dsh-tui-easy/`).
- Profile → `%DSH_HOME%\profiles\tui` (copied from the bundled `profile/`).

## Build from source (no npm)

```powershell
npm install -g @deepseek-ai/dsh            # the harness

# install the profile
$dest = "$env:DSH_HOME\profiles\tui"
New-Item -ItemType Directory -Force -Path "$dest\lib" | Out-Null
Copy-Item profile\package.json, profile\cordis.patch.yml $dest
Copy-Item profile\lib\*.js "$dest\lib"

# optional: the launcher (into your npm prefix, e.g. D:\nodejs)
Copy-Item launcher\deepseek.mjs, launcher\deepseek.cmd, launcher\deepseek.ps1 $env:NPM_PREFIX

deepseek
```

## Publishing / sharing

The plugin files are plain ES modules with the standard Cordis contract
(`name` / `inject` / `apply`); the profile wires them over `dsh-base`.

- Never commit `%DSH_HOME%\.credentials.yaml` or `settings.yaml` (they contain
  your API key / local settings; the repo `.gitignore` excludes them
  defensively).
- `LICENSE` copyright is `Copyright (c) 2026 EasyTZ` — change it if you fork.

To make it installable via the official plugin manager
(`dsh plugin --profile tui add <pkg>`), the plugin modules would be refactored
into a package with a `dsh.bundle.patch` manifest and package-name imports (like
`@deepseek-ai/dsh-headless`). Not needed for the `deepseek` CLI above.

## Known limitations

- Not a full-screen raw TUI: no rich card/diff rendering or syntax
  highlighting. Input is a multi-line editor — a pasted block becomes editable
  lines; ↑/↓ move, Enter submits, Ctrl+U clears the line. Reasoning, tool
  calls, and answers do stream token-by-token.
- Ctrl+C at the prompt quits; Ctrl+C mid-turn cancels the current turn.
- No tab-completion for commands, model ids, or paths.
- No `/login` flow: use `/key set <key>` (or the first-run prompt) for the API key.
