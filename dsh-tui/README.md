# dsh-tui — `deepseek` interactive terminal for DeepSeek Harness

A Claude Code / Codex-style **command-line REPL** for `@deepseek-ai/dsh`
(rc.7). It rides directly on `dsh-base` (the same coding agent, tools, model
selection, credentials, and permissions as the Web app) but has **no
browser/HTTP layer** — it is a plain terminal process.

## Run it

```powershell
deepseek                    # new interactive session
deepseek --resume <id>      # continue a persisted session
deepseek --list             # list persisted sessions (then --resume one)
deepseek --help             # app help
deepseek --version          # installed version
deepseek update             # force-upgrade the harness now
```

`deepseek` is a global command (installed at `D:\nodejs\deepseek.{mjs,cmd,ps1}`,
which is already on PATH, next to `claude` and `codex`). It launches
`dsh --profile tui`.

Typed at the `❯` prompt:

| Command        | Effect                                    |
|----------------|-------------------------------------------|
| `/help`        | list commands                             |
| `/model`       | list models; `/model <id>` switches       |
| `/key`         | show the API key; `/key set <key>`        |
| `/sessions`    | list persisted sessions                   |
| `/resume <id>` | continue another session                  |
| `/compact`     | summarize older context                   |
| `/cost`        | token usage estimate                      |
| `/permissions` | view/switch permission preset             |
| `/status`      | show session id, event count, and status  |
| `/clear`       | start a fresh session                     |
| `/quit`        | exit (also `/exit` or Ctrl+D)             |

Scripted/CI use works too — pipe stdin, and answers are plain text with no
ANSI colors:

```powershell
"Summarize this repo" | deepseek
```

## Default model

The default model is the latest one — **`deepseek-v4-pro`** (provider
`deepseek-official`, reasoning `high`). It comes from your saved selection in
`%DSH_HOME%\settings.yaml`:

```yaml
agent-default-model:
  provider: deepseek-official
  model: deepseek-v4-pro
  reasoningEffort: high
```

To switch models later, edit that file (or use the Web app's Models page); the
next `deepseek` launch picks it up.

## Auto-update

`deepseek` keeps the harness engine up to date automatically:

- On launch it checks the registry for a newer `@deepseek-ai/dsh` (throttled to
  once per 12 hours; the check is a plain HTTPS request, so it never delays
  startup or touches stdin).
- When a newer version exists it runs `npm install -g @deepseek-ai/dsh@latest`
  and re-syncs this profile's plugin dependencies to the matching versions
  before launching.
- `deepseek update` forces the same upgrade immediately.

Controls (environment variables):

| Variable                         | Effect                                |
|----------------------------------|---------------------------------------|
| `DEEPSEEK_AUTO_UPDATE=0`         | disable the automatic check           |
| `DEEPSEEK_UPDATE_INTERVAL_HOURS` | override the 12-hour check throttle   |

## Layout

- **Profile** — installed to `%DSH_HOME%\profiles\tui`; this directory is the
  source of truth.
  - `package.json` — `dsh.profile.bundles: ["@deepseek-ai/dsh-base"]` plus the
    plugin deps the auto-update keeps in lockstep with dsh.
  - `cordis.patch.yml` — persona, HMR off, tools mode, and the two plugin rows.
  - `lib/tui-startup.js` — parses `--resume` / `--help`.
  - `lib/tui-runner.js` — the interactive driver (Agent, REPL, tool activity).
- **Launcher** — `..\launcher\`, installed to `D:\nodejs\deepseek.{mjs,cmd,ps1}`.
  - `deepseek.mjs` — auto-update + spawns `dsh --profile tui`.
  - `deepseek.ps1` / `deepseek.cmd` — shims; the `.ps1` forwards pipeline input.

Sync the profile from this source dir after editing:

```powershell
$dest = "$env:DSH_HOME\profiles\tui"
Copy-Item package.json, cordis.patch.yml $dest
Copy-Item lib\*.js "$dest\lib"
```

## Is this a plugin? Publishing / open source

Yes — this is a **plugin** for DeepSeek Harness, and you can absolutely open
source it. It is two parts:

1. **A DSH profile** (`dsh-tui/`) — a composition that layers `@deepseek-ai/dsh-base`
   with two Cordis plugin modules (`lib/tui-startup.js`, `lib/tui-runner.js`).
   The profile is what `dsh --profile tui` boots.
2. **A launcher** (`launcher/`) — a thin `deepseek` command that auto-updates
   the harness and spawns the profile. This is local convenience, not part of
   the plugin contract.

The plugin files are plain ES modules with the standard Cordis contract
(`name` / `inject` / `apply`), so they are a proper plugin; the profile is just
the composition that wires them over `dsh-base`.

Two ways to share it:

### A. GitHub (simplest)

Put this whole directory in a repo (it already has `LICENSE`, `README.md`, and
`.gitignore`), then tell users to run a small setup:

```powershell
npm install -g @deepseek-ai/dsh            # the harness
$dest = "$env:DSH_HOME\profiles\tui"       # install the profile
New-Item -ItemType Directory -Force -Path "$dest\lib" | Out-Null
Copy-Item dsh-tui\package.json, dsh-tui\cordis.patch.yml $dest
Copy-Item dsh-tui\lib\*.js "$dest\lib"
# optional: install the launcher into your npm prefix (e.g. D:\nodejs)
Copy-Item launcher\deepseek.mjs, launcher\deepseek.cmd, launcher\deepseek.ps1 $env:NPM_PREFIX
```

The launcher is already relocatable — it derives all paths from its own
location (`import.meta.url`) and `$DSH_HOME`.

### B. npm bundle (more polished)

To make it installable with the official plugin manager
(`dsh plugin --profile tui add <your-package>`), refactor the plugin modules into
a package with a `dsh.bundle.patch` manifest and package-name imports (replacing
the relative `./lib/*.js` rows), then `npm publish`. The shipped bundles such as
`@deepseek-ai/dsh-headless` follow exactly this structure.

### Before you publish

- Never commit `%DSH_HOME%\.credentials.yaml` or `settings.yaml` (they contain
  your API key and local settings; they live outside this repo anyway).
- Replace the copyright line in `LICENSE` with your name/handle.

## Known limitations

- Line-based REPL, not a full-screen raw TUI: single-line input (Enter submits),
  no multi-line editing block or rich card/diff rendering. Reasoning, tool calls,
  and answers do stream token-by-token.
- Ctrl+C at the prompt quits; Ctrl+C mid-turn cancels the current turn.
- No tab-completion for commands, model ids, or paths.
- No `/login` flow: use `/key set <key>` (or the first-run prompt) for the API key.
- In-REPL model switching is not implemented yet (`/model` is read-only); the
  default comes from your saved selection / settings.
