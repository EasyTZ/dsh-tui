# Repository Guidelines

本仓库提供 `dsh-tui-easy`：一个面向 DeepSeek Harness 的终端 REPL 启动器，发布 `deepseek` 命令并捆绑 `tui` profile。项目为纯 ES 模块，无编译步骤。

## Project Structure & Module Organization

- `package.json`：npm 清单，定义 `bin: deepseek`、Node `>=20` 和发布文件。
- `launcher/`：`deepseek` 入口。`deepseek.mjs` 负责自更新、profile 引导与启动；`.cmd`、`.ps1` 是 Windows 启动脚本。
- `profile/`：Cordis profile 包，组合 `dsh-base`。`lib/tui-startup.js` 解析命令参数，`lib/tui-runner.js` 驱动交互式 Agent 与 REPL；`cordis.patch.yml` 配置插件与工具模式。
- `README.md`、`README.zh-CN.md`：用户文档与使用说明。

## Build, Test, and Development Commands

项目没有构建步骤，也没有 `scripts`。常用检查命令：

```powershell
node --check launcher/deepseek.mjs
node --check profile/lib/tui-runner.js
```

本地运行前先安装 harness，再直接启动：

```powershell
npm install -g @deepseek-ai/dsh
node launcher/deepseek.mjs --help
```

验证安装包行为：

```powershell
npm install -g .
deepseek --list
```

## Coding Style & Naming Conventions

- 使用 ES Modules、Node `>=20`。
- 使用 Tab 缩进，不使用空格；单引号；语句以分号结尾。
- 模块级常量为 `UPPER_SNAKE_CASE`，函数与变量使用 `camelCase`；文件使用 `kebab-case.js`。
- Cordis 插件必须导出 `name`、`inject`、`apply`。
- 为模块和关键函数补充 JSDoc，说明职责与注入服务。

## Testing Guidelines

目前没有自动化测试。提交前至少执行 `node --check`，并做一次冒烟验证：

```powershell
"Summarize this repo" | node launcher/deepseek.mjs
node launcher/deepseek.mjs --list
```

新增测试可沿用 Node 内置测试运行器，放置与实现相邻的 `*.test.js` 文件。

## Commit & Pull Request Guidelines

- 提交信息使用中文，保持单行、简洁，说明改动目的，例如 `重构: 将 dsh-tui/ 重命名为 profile/`。
- Pull Request 需说明改动背景、影响范围和手工验证步骤，并关联相关 issue。
- 涉及交互或终端输出时附上必要截图；不要提交 API key 或本地配置。

## Security & Configuration Tips

- 不要提交 `.credentials.yaml`、`settings.yaml` 或 `deepseek-update-state.json`，它们已列入 `.gitignore`。
- 自动更新可用 `DEEPSEEK_AUTO_UPDATE=0` 关闭，或用 `DEEPSEEK_UPDATE_INTERVAL_HOURS` 调整检查间隔。
- 配置文件和凭据应保存在用户级 `%DSH_HOME%`，避免写入仓库。
