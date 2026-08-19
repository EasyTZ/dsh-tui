# dsh-tui

A **Claude Code / Codex-style terminal REPL** for
[DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) (`rc.7`).

It rides directly on `dsh-base` — the same coding agent, tools, model selection,
credentials, and permissions as the Web app — but with **no browser/HTTP layer**:
it is a plain terminal process.

## Install

```powershell
npm install -g dsh-tui-easy
deepseek          # first run auto-installs the harness + profile, then starts the REPL
```

`deepseek` is a global command. On first launch it installs the
`@deepseek-ai/dsh` harness and the bundled `tui` profile into `%DSH_HOME%`,
then drops you at the `❯` prompt. It also keeps the harness up to date
automatically (throttled to once per 12 hours).

## What's in this repo

| Path           | Purpose                                                            |
|----------------|--------------------------------------------------------------------|
| `package.json` | The npm package: `bin` (`deepseek`) + bundled profile              |
| `dsh-tui/`     | The `tui` profile: composition over `dsh-base` + two Cordis plugins |
| `dsh-tui/lib/` | `tui-startup.js` (CLI parsing) and `tui-runner.js` (REPL driver)   |
| `launcher/`    | The `deepseek` command: auto-update + spawn `dsh --profile tui`    |

## Install from source (no npm)

```powershell
npm install -g @deepseek-ai/dsh            # the harness

# install the profile
$dest = "$env:DSH_HOME\profiles\tui"
New-Item -ItemType Directory -Force -Path "$dest\lib" | Out-Null
Copy-Item dsh-tui\package.json, dsh-tui\cordis.patch.yml $dest
Copy-Item dsh-tui\lib\*.js "$dest\lib"

# optional: install the launcher into your npm prefix (e.g. D:\nodejs)
Copy-Item launcher\deepseek.mjs, launcher\deepseek.cmd, launcher\deepseek.ps1 $env:NPM_PREFIX

deepseek        # new interactive session
```

## Documentation

Full usage, slash commands, auto-update behavior, and layout: see
[`dsh-tui/README.md`](dsh-tui/README.md).

## License

[MIT](LICENSE) © 2026 EasyTZ
