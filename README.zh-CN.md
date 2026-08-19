# dsh-tui

为 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) 打造的
**Claude Code / Codex 风格的终端 REPL**。它直接运行在 `dsh-base` 之上——和 Web 版
共用同一套编码 Agent、工具、模型选择与权限——但**没有浏览器/HTTP 层**，只是一个纯终端进程。

> 仓库名是 `dsh-tui`，npm 包名是 [`dsh-tui-easy`](https://www.npmjs.com/package/dsh-tui-easy)。

[English](README.md) · [简体中文](README.zh-CN.md)

## 安装

```powershell
npm install -g dsh-tui-easy
deepseek
```

首次运行会自动安装 `@deepseek-ai/dsh` 引擎和内置的 `tui` profile 到 `%DSH_HOME%`，
随后进入 `❯` 提示符。之后会自动保持引擎更新（每 12 小时节流检查一次）。

## 快速上手

```powershell
deepseek                      # 新建交互会话
deepseek --resume <id>        # 继续某个已保存的会话
deepseek --list               # 列出已保存的会话
"总结一下这个仓库" | deepseek   # 脚本 / CI 用法（纯文本输出，无颜色）
```

进入 REPL 后输入 `/help` 可查看全部命令。

## 仓库结构

| 路径           | 说明                                           |
|----------------|------------------------------------------------|
| `package.json` | npm 包清单（`bin: deepseek` + 内置 profile）    |
| `profile/`     | `tui` profile：`dsh-base` + 两个 Cordis 插件    |
| `launcher/`    | `deepseek` 命令：自动更新 + 启动 `dsh --profile tui` |

## 文档

完整用法、斜杠命令、配置与已知限制见 [`profile/README.md`](profile/README.md)。

## 许可

[MIT](LICENSE) © 2026 EasyTZ
