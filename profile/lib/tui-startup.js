import { Command } from "commander";
import { parseCmdline } from "@deepseek-ai/dsh-cmdline";

/**
 * The interactive TUI's command-line provider: parses the app's own flags
 * (`--resume <sessionId>`, `--help`), then publishes the `tuiStartup` service.
 * The runner is an ordinary consumer whose activation waits on that service.
 * @module tui-startup
 */
const name = "tui-startup";
/** Services required before the startup options can be resolved. */
const inject = ["cmdlineArgs"];
/** Service provided by this plugin and injected by the interactive runner. */
const TUI_STARTUP_SERVICE = "tuiStartup";

/**
 * This app's command: the resume flag, its description, and its help text.
 * @returns a fresh program, so one process can parse more than once (tests).
 */
function tuiCommand() {
	return new Command()
		.name("dsh --profile tui")
		.description("Interactive DeepSeek Harness terminal REPL (Claude Code style).")
		.helpOption("-h, --help", "show this help")
		.option("-r, --resume [sessionId]", "continue a persisted session (interactive picker without an id)")
		.option("-c, --continue", "continue the most recent persisted session")
		.option("-l, --list", "list persisted sessions and exit")
		.addHelpText("after", `
Examples:
  dsh --profile tui                          start a new interactive session
  dsh --profile tui -c                       continue the most recent session
  dsh --profile tui -r                       pick a recent session to continue
  dsh --profile tui -r session-xxxx          continue an earlier session
  dsh --profile tui --list                   list persisted sessions and exit
`);
}

/**
 * Parse and provide the startup options as an ordinary Cordis service. On
 * `--help` (and on a parse error) `parseCmdline` writes text and requests exit,
 * so nothing is provided and the runner never activates.
 * @param ctx - plugin context carrying the command line.
 */
function apply(ctx) {
	const program = tuiCommand();
	program.action(() => {
		const opts = program.opts();
		const resumeArg = opts.resume;
		const resumeSessionId = typeof resumeArg === "string" && resumeArg.trim() !== "" ? resumeArg.trim() : void 0;
		ctx.provide(TUI_STARTUP_SERVICE, {
			resumeSessionId,
			resumeInteractive: resumeArg === true,
			listOnly: opts.list === true,
			continueLast: opts.continue === true
		});
	});
	parseCmdline(ctx, program);
}

export { TUI_STARTUP_SERVICE, apply, inject, name };
