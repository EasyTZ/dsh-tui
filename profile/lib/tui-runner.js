import { randomUUID } from "node:crypto";
import { createInterface, emitKeypressEvents } from "node:readline";
import { installModelSelection } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { TUI_STARTUP_SERVICE } from "./tui-startup.js";
import { createEditor } from "./tui-editor.js";

/**
 * Interactive terminal driver. Keeps ONE live Agent across many turns, streams
 * reasoning/tool activity and the answer as they happen, serves slash commands
 * (model/key/compact/cost/permissions/resume), surfaces ask_user_question and
 * permission-approval prompts as interactive terminal questions, and answers
 * them through the shared readline.
 * @module tui-runner
 */
const name = "tui-runner";
const inject = [
	"agentDefaultModel", "agents", "sessions", "llm", "credentials",
	"userQuestions", "approval", "commands", "tokenMeter", "permissionPresets",
	"sessionQuery", TUI_STARTUP_SERVICE
];

/** The credential reference the DeepSeek adapter resolves per request. */
const API_KEY_REF = "DEEPSEEK_API_KEY";

/** ANSI styling, stripped when stdout is not a terminal (piped/scripted runs). */
const color = Boolean(process.stdout.isTTY);
const C = {
	bold: color ? "\x1b[1m" : "",
	dim: color ? "\x1b[2m" : "",
	green: "",
	yellow: "",
	cyan: "",
	red: "",
	reset: color ? "\x1b[0m" : ""
};
const wrap = (code, text) => C[code] + text + C.reset;

/** Color themes: SGR color codes per role; `styles` toggles bold/dim. */
const THEMES = {
	dark: { green: 32, yellow: 33, cyan: 36, red: 31, styles: true },
	light: { green: 34, yellow: 33, cyan: 36, red: 31, styles: true },
	plain: { green: 0, yellow: 0, cyan: 0, red: 0, styles: false }
};
let currentTheme = process.env.DEEPSEEK_TUI_THEME || "dark";

function applyTheme(name) {
	const t = THEMES[name] || THEMES.dark;
	for (const key of ["green", "yellow", "cyan", "red"]) {
		const n = t[key];
		C[key] = color && n ? `\x1b[${n}m` : "";
	}
	C.bold = color && t.styles ? "\x1b[1m" : "";
	C.dim = color && t.styles ? "\x1b[2m" : "";
	currentTheme = Object.hasOwn(THEMES, name) ? name : "dark";
}
applyTheme(currentTheme);

/** Join the text blocks of an assistant message. */
function textOf(message) {
	if (!message || !Array.isArray(message.content)) return "";
	return message.content.filter((block) => block.type === "text").map((block) => block.text).join("");
}

/** Print a resumed session's prior human/assistant turns as plain conversation. */
function showHistory(io, session) {
	const events = session.events;
	let hasHuman = false;
	for (const event of events) {
		if (event.type === "user/message" && event.data?.source?.kind === "user") {
			const text = textOf(event.data);
			if (text) {
				hasHuman = true;
				break;
			}
		}
	}
	if (!hasHuman) return;
	io.out(`\n${wrap("bold", "previous conversation")}`);
	for (const event of events) {
		if (event.type === "user/message") {
			if (event.data?.source?.kind !== "user") continue;
			const text = textOf(event.data);
			if (text) io.out(`\n${wrap("bold", "❯ you")} ${text}`);
		} else if (event.type === "assistant/message") {
			const text = textOf(event.data.message);
			if (text) io.out(`\n${wrap("bold", "agent")} ${text}`);
		}
	}
	io.out("");
}

/** A short, lossless-ish preview of a tool call's raw JSON arguments. */
function argPreview(raw, max = 120) {
	if (typeof raw !== "string" || raw.trim() === "") return "";
	let out = raw.trim();
	try {
		out = JSON.stringify(JSON.parse(out));
	} catch {
		/* not JSON — keep the raw string */
	}
	return out.length > max ? out.slice(0, max) + "…" : out;
}

/** Mask a secret for display: keep first 4 and last 4 characters. */
function maskSecret(value) {
	if (typeof value !== "string" || value.length <= 8) return value ? "••••" : "(empty)";
	return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** A compact relative age for a session's createdAt (epoch ms). */
function ago(ms) {
	if (!ms) return "?";
	const s = Math.floor((Date.now() - ms) / 1000);
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	return `${d}d ago`;
}

/** Format a balance record as "12.34 CNY". */
function formatBalance(b) {
	return `${b.total.toFixed(2)} ${b.currency}`;
}

/** Fetch the DeepSeek account balance, or null on failure. */
async function fetchBalance(credentials) {
	try {
		const resolved = await credentials.resolve(API_KEY_REF);
		if (!resolved) return null;
		const base = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
		const res = await fetch(`${base}/user/balance`, {
			headers: { Authorization: `Bearer ${resolved.value}` },
			signal: AbortSignal.timeout(8000)
		});
		if (!res.ok) return null;
		const data = await res.json();
		const info = data?.balance_infos?.[0];
		if (!info) return null;
		return {
			currency: info.currency || "CNY",
			total: Number(info.total_balance),
			granted: Number(info.granted_balance),
			toppedUp: Number(info.topped_up_balance)
		};
	} catch {
		return null;
	}
}

/** Create a fresh agent on a new persisted session, using a mutable model ref. */
async function makeAgent(agents, modelRef, resumeSessionId) {
	const agentOptions = { provider: modelRef.current.provider, model: modelRef.current.model };
	const setup = (agentCtx) => {
		installModelSelection(agentCtx, modelRef);
	};
	const handle = resumeSessionId !== void 0
		? await agents.resume({ resumeSessionId: SessionId(resumeSessionId), agentOptions, setup })
		: await agents.create({ sessionId: SessionId(`session-${randomUUID()}`), meta: { cwd: process.cwd() }, agentOptions, setup });
	await handle.agent.whenIdle();
	return handle;
}

function showBanner(io, selection, sessionId, balance) {
	io.out(`\n${wrap("bold", "DeepSeek Harness — interactive terminal")}`);
	io.out(`  ${wrap("dim", "session")} ${sessionId}`);
	io.out(`  ${wrap("dim", "model")}   ${selection.provider} / ${selection.model}`);
	if (balance) io.out(`  ${wrap("dim", "balance")} ${formatBalance(balance)}`);
	io.out(`  ${wrap("dim", "cwd")}     ${process.cwd()}`);
	io.out(`  ${wrap("dim", "type /help for commands, /quit to exit")}\n`);
}

const HELP_ROWS = [
	["/help", "show this list"],
	["/model", "list models; /model <id> switches"],
	["/key", "show the API key; /key set <key> | /key unset"],
	["/compact", "summarize older context"],
	["/cost", "token usage estimate"],
	["/permissions", "view/switch permission preset"],
	["/resume", "/resume <id> continue another session"],
	["/sessions", "list persisted sessions"],
	["/thinking", "toggle reasoning (thinking) display"],
	["/theme", "color theme: dark | light | plain"],
	["/status", "show session id, event count, and status"],
	["/clear", "start a fresh session (discards the current one)"],
	["/quit", "exit (also /exit or Ctrl+D)"]
];

function printHelp(io, engineCommands = []) {
	io.out(wrap("bold", "Commands"));
	for (const [command, description] of HELP_ROWS) io.out(`  ${wrap("cyan", command.padEnd(13))} ${description}`);
	if (engineCommands.length > 0) {
		io.out(wrap("bold", "Engine"));
		for (const c of engineCommands) io.out(`  ${wrap("cyan", `/${c.name}`)}  ${c.description}`);
	}
}

/** Ask the human in the terminal: render options and return structured answers. */
function askInTerminal(request, { question, io, cancelPending }) {
	return (async () => {
		const answers = [];
		const onAbort = () => cancelPending();
		request.signal?.addEventListener("abort", onAbort, { once: true });
		try {
			for (const q of request.questions) {
				if (request.signal?.aborted) break;
				io.out(`\n${wrap("bold", q.header ? q.header : "Question")}: ${q.question}`);
				if (q.detail) io.out(wrap("dim", q.detail));
				if (q.options && q.options.length > 0) {
					q.options.forEach((opt, i) => {
						io.out(`  ${i + 1}. ${opt.label}${opt.description ? wrap("dim", ` — ${opt.description}`) : ""}`);
					});
					const hint = q.multiSelect ? `1-${q.options.length} (comma-separated)` : `1-${q.options.length}`;
					const raw = await question(`  ${wrap("green", "❯")} ${hint}: `);
					answers.push({ id: q.id, selected: parseSelection(raw, q), custom: void 0 });
				} else {
					const raw = await question(`  ${wrap("green", "❯")} `);
					answers.push({ id: q.id, selected: [], custom: raw ?? "" });
				}
			}
		} finally {
			request.signal?.removeEventListener("abort", onAbort);
		}
		return { answers };
	})();
}

function parseSelection(raw, q) {
	if (raw === null || raw === void 0) return [];
	const labels = [];
	for (const part of String(raw).split(/[,\s]+/).filter(Boolean)) {
		const n = Number(part);
		if (Number.isInteger(n) && n >= 1 && n <= q.options.length) {
			labels.push(q.options[n - 1].label);
		} else {
			const found = q.options.find((opt) => opt.label.toLowerCase() === part.toLowerCase());
			labels.push(found ? found.label : part);
		}
	}
	return labels;
}

/** Ask a permission (approval) question in the terminal: y/N. */
function askApproval(req, { question, io, cancelPending }) {
	return (async () => {
		const onAbort = () => cancelPending();
		req.signal?.addEventListener("abort", onAbort, { once: true });
		try {
			io.out(`\n${wrap("yellow", "⚠ permission required")} — ${wrap("bold", req.toolName)}`);
			if (req.reason) io.out(wrap("dim", req.reason));
			const raw = await question(`  ${wrap("green", "❯")} Allow? [y/N] `);
			if (raw === null) return "cancelled";
			return /^y(es)?$/i.test(raw.trim()) ? "allowed-once" : "rejected";
		} finally {
			req.signal?.removeEventListener("abort", onAbort);
		}
	})();
}

/**
 * Interactive single-choice picker over labeled options. Renders the list with
 * a highlight moved by ↑/↓ (or j/k), confirms with Enter, and cancels with
 * q/Esc/Ctrl+C. Works both before the line editor starts and mid-REPL: it
 * restores stdin to the raw-mode state it found, so a running editor keeps
 * working afterwards. Resolves to the chosen option's `value`, or null.
 */
async function pickOption(io, options, title, initialIndex = 0) {
	if (options.length === 0) {
		io.out(wrap("yellow", "nothing to choose"));
		return null;
	}
	if (!process.stdin.isTTY) {
		io.out(wrap("yellow", "the interactive picker needs a terminal"));
		return null;
	}
	const stdin = process.stdin;
	const wasRaw = stdin.isRaw;
	emitKeypressEvents(stdin);
	stdin.setRawMode(true);
	stdin.resume();

	let selected = Math.max(0, Math.min(initialIndex, options.length - 1));
	let settled = false;
	let settle;
	const done = new Promise((resolve) => { settle = resolve; });

	const lineOf = (opt, i) => (i === selected
		? `${wrap("green", "❯")} ${wrap("bold", opt.label)}`
		: `  ${opt.label}`);

	let painted = false;
	function paint() {
		if (!painted) {
			process.stdout.write(`\n${wrap("dim", title)}\n`);
			for (let i = 0; i < options.length; i += 1) process.stdout.write(`\x1b[2K${lineOf(options[i], i)}\n`);
			painted = true;
		} else {
			process.stdout.write(`\x1b[${options.length}A`);
			for (let i = 0; i < options.length; i += 1) process.stdout.write(`\x1b[2K${lineOf(options[i], i)}\n`);
		}
	}

	function finish(value) {
		if (settled) return;
		settled = true;
		stdin.removeListener("keypress", onKeypress);
		stdin.setRawMode(wasRaw);
		if (!wasRaw) stdin.pause();
		settle(value);
	}

	function onKeypress(str, key) {
		if (key.name === "up" || str === "k") {
			selected = (selected - 1 + options.length) % options.length;
			paint();
		} else if (key.name === "down" || str === "j") {
			selected = (selected + 1) % options.length;
			paint();
		} else if (key.name === "return") {
			finish(options[selected].value);
		} else if (key.name === "escape" || (key.ctrl && key.name === "c") || str === "q") {
			finish(null);
		}
	}

	stdin.on("keypress", onKeypress);
	paint();
	return await done;
}

/**
 * Interactive session picker for `-r` with no id. Renders recent sessions
 * (newest first) and resolves to the chosen session id or null.
 */
async function pickSession(io, records, titleById) {
	if (records.length === 0) {
		io.out(wrap("yellow", "no persisted sessions to resume"));
		return null;
	}
	if (!process.stdin.isTTY) {
		io.out(wrap("yellow", "the interactive picker needs a terminal — use -r <id> or -c"));
		return null;
	}
	const limit = 20;
	const items = records.slice(0, limit).map((rec) => {
		const h = rec.header;
		return { id: h.id, createdAt: h.createdAt, label: titleById.get(h.id) || h.cwd || "(no title)" };
	});
	const options = items.map((item) => ({
		value: item.id,
		label: `${item.id}  ${ago(item.createdAt)}  ${item.label}`
	}));
	return pickOption(io, options, `select a session (↑/↓ move, Enter choose, q/Esc cancel) — showing ${items.length} of ${records.length}`);
}

async function run(ctx, startup, io) {
	await ctx.get("loader")?.await();
	const agents = ctx.get("agents");
	const sessions = ctx.get("sessions");
	const defaultModel = ctx.get("agentDefaultModel");
	const llm = ctx.get("llm");
	const credentials = ctx.get("credentials");
	const userQuestions = ctx.get("userQuestions");
	const commands = ctx.get("commands");
	const tokenMeter = ctx.get("tokenMeter");
	const permissionPresets = ctx.get("permissionPresets");
	const sessionQuery = ctx.get("sessionQuery");
	if (!agents || !sessions || !defaultModel || !llm || !credentials || !userQuestions || !commands || !tokenMeter || !permissionPresets || !sessionQuery) {
		throw new Error("tui-runner: core services missing");
	}

	// Load persisted sessions (newest first) with optional titles.
	async function loadSessions() {
		const records = await sessionQuery.listSessions();
		const ids = records.map((r) => r.header.id);
		const titleById = new Map();
		try {
			const results = await sessionQuery.readTitleSnapshots(ids);
			for (const r of results) {
				if (r.status === "fulfilled" && r.value.title) titleById.set(r.sessionId, r.value.title.title);
			}
		} catch {
			/* titles are optional; the header-only list still renders */
		}
		return { records, titleById };
	}

	// Print persisted sessions (newest first), with titles when available.
	async function listSessions() {
		const { records, titleById } = await loadSessions();
		io.out(wrap("dim", "sessions (newest first)"));
		for (const rec of records) {
			const h = rec.header;
			const mark = rec.live ? wrap("green", "●") : " ";
			const label = titleById.get(h.id) || h.cwd || "(no title)";
			io.out(`  ${mark} ${h.id}  ${wrap("dim", ago(h.createdAt))}  ${label}`);
		}
	}

	// `deepseek --list`: print sessions and exit without creating an agent.
	if (startup.listOnly) {
		await listSessions();
		io.exit(0);
		return;
	}

	// Mutable model selection: mutating `current` switches the live agent's next step.
	const modelRef = { current: defaultModel.currentSelection(), assembled: void 0 };

	// Resolve the session to open: `-r/--resume <id>` wins; `-r` with no id
	// opens the interactive picker; `-c/--continue` picks the most recent
	// session; otherwise a fresh session.
	let resumeSessionId = startup.resumeSessionId;
	if (startup.resumeInteractive) {
		const { records, titleById } = await loadSessions();
		resumeSessionId = await pickSession(io, records, titleById);
		if (resumeSessionId === null) {
			io.out(wrap("dim", "cancelled"));
			io.exit(0);
			return;
		}
	} else if (resumeSessionId === void 0 && startup.continueLast) {
		const { records } = await loadSessions();
		if (records.length > 0) {
			resumeSessionId = records[0].header.id;
			io.out(wrap("dim", `continuing ${resumeSessionId}`));
		} else {
			io.out(wrap("dim", "no previous session — starting a new one"));
		}
	}

	// Input: a multi-line editor for interactive terminals (a paste becomes real
	// lines, Enter submits); a line-based readline for piped/scripted input.
	let closed = false;
	let turnActive = false;
	let shouldExit = false;
	let showThinking = true;
	let currentInput = "";
	let readInput;
	let editor = null;
	let rl = null;

	const lineQueue = [];
	const lineWaiters = [];
	function deliverLine(line) {
		const waiter = lineWaiters.shift();
		if (waiter) waiter(line);
		else lineQueue.push(line);
	}
	function readLine() {
		return new Promise((resolve) => {
			if (lineQueue.length) return resolve(lineQueue.shift());
			if (closed) return resolve(null);
			lineWaiters.push(resolve);
		});
	}
	function cancelPending() {
		while (lineWaiters.length) lineWaiters.shift()(null);
	}

	if (process.stdin.isTTY) {
		// Interactive: enable bracketed paste + raw mode, drive a multi-line editor.
		if (process.stdout.isTTY) {
			process.stdout.write("\x1b[?2004h");
			process.once("exit", () => {
				try { process.stdout.write("\x1b[?2004l"); } catch { /* ignore */ }
			});
		}
		process.stdin.setRawMode(true);
		editor = createEditor(process.stdin, process.stdout);
		readInput = (promptText) => editor.read(promptText);
	} else {
		// Piped/scripted: readline splits stdin into lines; each line is one input.
		rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
		rl.on("line", (line) => deliverLine(line));
		rl.on("close", () => {
			closed = true;
			while (lineWaiters.length) lineWaiters.shift()(null);
		});
		readInput = () => readLine();
	}
	function question(promptText) {
		return readInput(promptText);
	}
	const prompt = () => (process.stdin.isTTY ? wrap("green", "❯ ") : "");

	// Create or resume the agent.
	let handle;
	let agent;
	try {
		handle = await makeAgent(agents, modelRef, resumeSessionId);
		agent = handle.agent;
	} catch (error) {
		// `-c/--continue` picks a session automatically, so a failed resume falls
		// back to a fresh session instead of exiting; an explicit --resume still
		// surfaces its error.
		if (startup.continueLast && startup.resumeSessionId === void 0 && resumeSessionId !== void 0) {
			io.out(wrap("yellow", `⚠ could not continue ${resumeSessionId} (${error instanceof Error ? error.message : String(error)}) — starting a new session`));
			handle = await makeAgent(agents, modelRef, void 0);
			agent = handle.agent;
		} else {
			throw error;
		}
	}

	// Route Ctrl+C during a turn to the live agent (cancel the turn) instead of
	// exiting the process.
	if (editor) {
		editor.setInterrupt(() => {
			if (!turnActive) return;
			try {
				agent.cancel({ kind: "user" });
			} catch {
				/* ignore */
			}
			io.out(`\n${wrap("yellow", "✖ cancelled")}`);
			if (currentInput) {
				io.out(wrap("dim", "  submitted:"));
				for (const ln of currentInput.split("\n")) io.out(`    ${wrap("dim", ln)}`);
			}
		});
	}

	// Streaming display state.
	let dispMode = "idle"; // idle | reasoning | text
	let sawText = false;
	const out = (s) => process.stdout.write(s);

	function showChunk(chunk) {
		switch (chunk.type) {
			case "reasoning-delta":
				if (!showThinking) return;
				if (dispMode !== "reasoning") {
					out(`\n${wrap("dim", "⚙ thinking")}\n`);
					out(`${wrap("dim", "  Ctrl+C to cancel")}\n`);
					dispMode = "reasoning";
				}
				out(wrap("dim", chunk.text));
				break;
			case "text-delta":
				if (dispMode !== "text") {
					out("\n");
					dispMode = "text";
				}
				out(chunk.text);
				sawText = true;
				break;
			default:
				break;
		}
	}

	ctx.on("session/event", (session, event) => {
		if (session.id !== agent.session.id) return;
		switch (event.type) {
			case "step/start":
				dispMode = "idle";
				break;
			case "assistant/chunk":
				showChunk(event.data.chunk);
				break;
			case "tool/call": {
				if (dispMode !== "idle") out("\n");
				const preview = argPreview(event.data.arguments);
				io.out(`  ${wrap("dim", `⏺ ${event.data.name}${preview ? ` ${preview}` : ""}`)}`);
				dispMode = "idle";
				break;
			}
			default:
				break;
		}
	});

	const balanceStart = await fetchBalance(credentials);
	let lastBalance = balanceStart;
	showBanner(io, modelRef.current, agent.session.id, balanceStart);
	showHistory(io, agent.session);

	// First-use API key onboarding.
	try {
		const info = await credentials.describe(API_KEY_REF);
		if (!info.configured && process.stdin.isTTY) {
			io.out(`${wrap("yellow", "No DeepSeek API key configured.")}`);
			const key = await question(`${wrap("green", "❯")} Enter your DeepSeek API key (sk-…): `);
			if (key && key.trim()) {
				await credentials.set(API_KEY_REF, key.trim());
				io.out(wrap("dim", "API key saved."));
			}
		}
	} catch (error) {
		io.out(wrap("yellow", `⚠ could not check credentials: ${error instanceof Error ? error.message : String(error)}`));
	}

	// Register the terminal answerers: ask_user_question + permission approvals.
	userQuestions.registerProvider({
		ask: (request) => askInTerminal(request, { question, io, cancelPending })
	});
	ctx.on("approval/request", (req, next) => {
		if (req.agent !== agent) return next();
		return askApproval(req, { question, io, cancelPending });
	});

	async function switchModel(modelId) {
		const next = { provider: modelRef.current.provider, model: modelId, reasoningEffort: modelRef.current.reasoningEffort };
		modelRef.current = next;
		try {
			await defaultModel.saveSelection(next);
		} catch (error) {
			io.out(wrap("yellow", `⚠ model switched for this session but not saved: ${error instanceof Error ? error.message : String(error)}`));
		}
		io.out(`${wrap("dim", "model")} ${next.provider} / ${next.model}`);
	}

	async function listModels() {
		const provider = modelRef.current.provider;
		io.out(`${wrap("dim", "models")} ${provider}`);
		try {
			const models = await llm.listModels(provider);
			for (const m of models) {
				const mark = m.id === modelRef.current.model ? wrap("green", "●") : " ";
				const label = [m.name || m.id, m.description].filter(Boolean).join(" — ");
				io.out(`  ${mark} ${m.id}  ${wrap("dim", label)}`);
			}
		} catch (error) {
			io.out(wrap("yellow", `⚠ could not list models: ${error instanceof Error ? error.message : String(error)}`));
		}
	}

	async function showKey() {
		try {
			const info = await credentials.describe(API_KEY_REF);
			if (!info.configured) {
				io.out(wrap("yellow", "API key: not configured (set with /key set <key>)"));
				return;
			}
			const resolved = await credentials.resolve(API_KEY_REF);
			const value = resolved ? maskSecret(resolved.value) : "(unknown)";
			io.out(`API key: ${value}  ${wrap("dim", `source: ${info.source || "?"}`)}`);
		} catch (error) {
			io.out(wrap("yellow", `⚠ could not read key: ${error instanceof Error ? error.message : String(error)}`));
		}
	}

	// Print the whole conversation, token usage, and the balance delta before
	// exiting (used by /quit).
	async function showSessionSummary() {
		io.out(`\n${wrap("bold", "session summary")}`);
		io.out(`  ${wrap("dim", "session")} ${agent.session.id}`);
		showHistory(io, agent.session);
		try {
			const m = tokenMeter.measure(agent.session);
			io.out(`  ${wrap("dim", "tokens")} surface ${m.surfaceTokens} · total ${m.totalTokens}`);
		} catch {
			/* ignore */
		}
		const now = await fetchBalance(credentials);
		if (balanceStart && now) {
			const cost = balanceStart.total - now.total;
			io.out(`  ${wrap("dim", "balance")} ${formatBalance(balanceStart)} → ${formatBalance(now)}`);
			io.out(`  ${wrap("dim", "cost")} ${cost >= 0 ? cost.toFixed(4) : "—"} ${now.currency}`);
		} else if (now) {
			io.out(`  ${wrap("dim", "balance")} ${formatBalance(now)}`);
		} else {
			io.out(wrap("yellow", "  ⚠ balance unavailable"));
		}
		io.out("");
	}

	// Per-turn annotation: money spent this turn + current balance.
	async function showTurnCost(events, firstSeq) {
		const u = turnTokenUsage(events, firstSeq);
		const now = await fetchBalance(credentials);
		if (!now) return;
		const cost = lastBalance ? Math.max(0, lastBalance.total - now.total) : 0;
		io.out(`  ${wrap("dim", `· 本次花费 ${cost.toFixed(4)} ${now.currency} · 余额 ${formatBalance(now)} · tokens ${u.input}→${u.output}`)}`);
		lastBalance = now;
	}

	const myNames = new Set(HELP_ROWS.map(([c]) => c.slice(1)));
	const engineCommands = commands.list(agent).filter((c) => !myNames.has(c.name));

	// Main REPL loop. Run until EOF with the line queue drained (readLine
	// returns null) or /quit.
	while (!shouldExit) {
		const raw = await question(prompt());
		if (raw === null) break;
		const line = raw.trim();
		if (line === "") continue;

		if (line.startsWith("/")) {
			const [rawCommand, ...rest] = line.slice(1).split(/\s+/);
			const command = rawCommand.toLowerCase();
			const arg = rest.join(" ");
			switch (command) {
				case "help":
					printHelp(io, engineCommands);
					break;
				case "model":
					if (arg === "") await listModels();
					else await switchModel(arg);
					break;
				case "key": {
					const [subRaw, ...keyParts] = rest;
					const sub = (subRaw || "").toLowerCase();
					if (sub === "set" && keyParts.length > 0) {
						try {
							await credentials.set(API_KEY_REF, keyParts.join(" ").trim());
							io.out(wrap("dim", "API key saved."));
						} catch (error) {
							io.out(wrap("red", `✖ ${error instanceof Error ? error.message : String(error)}`));
						}
					} else if (sub === "unset") {
						try {
							await credentials.unset(API_KEY_REF);
							io.out(wrap("dim", "API key removed."));
						} catch (error) {
							io.out(wrap("red", `✖ ${error instanceof Error ? error.message : String(error)}`));
						}
					} else {
						await showKey();
					}
					break;
				}
				case "compact": {
					io.out(wrap("dim", "compacting…"));
					const execution = await commands.execute(agent, "/compact", new AbortController().signal);
					if (execution) io.out(execution.result.text ?? wrap("dim", "compacted."));
					else io.out(wrap("yellow", "⚠ /compact is not available"));
					break;
				}
				case "cost": {
					const m = tokenMeter.measure(agent.session);
					io.out(`${wrap("dim", "tokens")} surface ${m.surfaceTokens} · total ${m.totalTokens}`);
					break;
				}
				case "permissions":
				case "perms": {
					if (arg === "") {
						const current = permissionPresets.current(agent.session.events);
						io.out(wrap("dim", "permission presets"));
						for (const pname of permissionPresets.names) {
							const opt = permissionPresets.optionOf(pname);
							const mark = pname === current ? wrap("green", "●") : " ";
							io.out(`  ${mark} ${pname}  ${wrap("dim", opt.label || "")}`);
						}
					} else {
						try {
							permissionPresets.set(agent.session, arg);
							io.out(`${wrap("dim", "permissions")} ${arg}`);
						} catch (error) {
							io.out(wrap("red", `✖ ${error instanceof Error ? error.message : String(error)}`));
						}
					}
					break;
				}
				case "sessions":
				case "list":
					await listSessions();
					break;
				case "resume": {
					if (arg === "") {
						io.out(wrap("yellow", "usage: /resume <sessionId>"));
						break;
					}
					io.out(wrap("dim", "resuming…"));
					await sessions.flush(agent.session).catch(() => {});
					await handle.dispose().catch(() => {});
					try {
						handle = await makeAgent(agents, modelRef, arg);
						agent = handle.agent;
						io.out(`${wrap("dim", "resumed")} ${agent.session.id}`);
						showHistory(io, agent.session);
					} catch (error) {
						handle = await makeAgent(agents, modelRef, void 0);
						agent = handle.agent;
						io.out(wrap("yellow", `⚠ resume failed (${error instanceof Error ? error.message : String(error)}); started fresh ${agent.session.id}`));
					}
					break;
				}
				case "thinking":
					showThinking = !showThinking;
					io.out(wrap("dim", `reasoning display ${showThinking ? "on" : "off"}`));
					break;
				case "theme": {
					if (arg === "") {
						if (process.stdin.isTTY) {
							const names = Object.keys(THEMES);
							const options = names.map((n) => ({ value: n, label: n }));
							const chosen = await pickOption(io, options, "color theme (↑/↓ move, Enter choose, q/Esc cancel)", names.indexOf(currentTheme));
							if (chosen === null) {
								io.out(wrap("dim", "theme unchanged"));
							} else {
								applyTheme(chosen);
								io.out(`${wrap("dim", "theme")} ${wrap("bold", currentTheme)}`);
							}
						} else {
							io.out(`${wrap("dim", "theme")} ${wrap("bold", currentTheme)}`);
							for (const name of Object.keys(THEMES)) io.out(`  ${name === currentTheme ? wrap("green", "●") : " "} ${name}`);
							io.out(wrap("dim", "type /theme <name> to switch"));
						}
					} else {
						applyTheme(arg);
						io.out(`${wrap("dim", "theme")} ${wrap("bold", currentTheme)}`);
					}
					break;
				}
				case "status":
					io.out(`${wrap("dim", "session")} ${agent.session.id}  ${wrap("dim", "events")} ${agent.session.seq}  ${wrap("dim", "status")} ${agent.status}  ${wrap("dim", "model")} ${modelRef.current.model}`);
					break;
				case "clear": {
					io.out(wrap("dim", "starting a fresh session…"));
					await sessions.flush(agent.session).catch(() => {});
					await handle.dispose().catch(() => {});
					handle = await makeAgent(agents, modelRef, void 0);
					agent = handle.agent;
					io.out(`${wrap("dim", "new session")} ${agent.session.id}`);
					break;
				}
				case "quit":
				case "exit":
					await showSessionSummary();
					shouldExit = true;
					break;
				default: {
					// Delegate unknown slash commands to the engine command registry
					// (e.g. /plan, /goal, /feedback, /permission, /compact).
					const execution = await commands.execute(agent, line, new AbortController().signal);
					if (execution) io.out(execution.result.text ?? wrap("dim", "done."));
					else io.out(`${wrap("red", "unknown command")} /${command} — try /help`);
					break;
				}
			}
			if (shouldExit) break;
			continue;
		}

		// Ordinary message → one turn through the live agent.
		const firstSeq = agent.session.seq;
		sawText = false;
		dispMode = "idle";
		currentInput = raw;
		turnActive = true;
		try {
			agent.followup(createUserMessage({
				content: [{ type: "text", text: raw }],
				source: { kind: "user" }
			}));
			await agent.whenIdle();
		} catch (error) {
			io.out(wrap("red", `✖ ${error instanceof Error ? error.message : String(error)}`));
		} finally {
			turnActive = false;
		}
		if (dispMode !== "idle") out("\n");
		dispMode = "idle";

		// Fallback: if no text streamed, print the assembled answer.
		if (!sawText) {
			const text = lastAssistantText(agent.session.events, firstSeq);
			if (text) {
				out(`\n${wrap("bold", text.trimEnd())}\n`);
			}
		}
		printOutcome(agent.session.events, firstSeq, io);
		await showTurnCost(agent.session.events, firstSeq);
		try {
			await sessions.flush(agent.session);
		} catch {
			/* best-effort */
		}
		out("\n");
	}

	// Graceful exit: release the terminal (exit raw mode + stop stdin — a
	// raw-mode TTY keeps the event loop alive, which is what made /quit hang),
	// flush the durable log, then hand off to the launcher.
	if (process.stdin.isTTY) {
		try { process.stdin.setRawMode(false); } catch { /* ignore */ }
	}
	if (rl) rl.close();
	process.stdin.pause();
	try {
		await sessions.flush(agent.session);
	} catch {
		/* ignore */
	}
	try {
		await handle.dispose();
	} catch {
		/* ignore */
	}
	io.exit(0);
}

/** Last non-empty assistant text after `firstSeq`. */
function lastAssistantText(events, firstSeq) {
	let text = "";
	for (const event of events) {
		if (event.seq < firstSeq) continue;
		if (event.type === "assistant/message") {
			const joined = textOf(event.data.message);
			if (joined !== "") text = joined;
		}
	}
	return text;
}

/** Sum one turn's provider token usage from its assistant messages. */
function turnTokenUsage(events, firstSeq) {
	let input = 0;
	let output = 0;
	for (const event of events) {
		if (event.seq < firstSeq) continue;
		if (event.type === "assistant/message" && event.data.usage) {
			input += event.data.usage.inputTokens || 0;
			output += event.data.usage.outputTokens || 0;
		}
	}
	return { input, output };
}

/** Print a turn's terminal outcome (error / aborted). */
function printOutcome(events, firstSeq, io) {
	for (const event of events) {
		if (event.seq < firstSeq) continue;
		if (event.type !== "turn/end") continue;
		const reason = event.data.reason;
		if (reason !== void 0 && reason.kind === "error") {
			io.out(`  ${wrap("red", `✖ ${reason.error.code}: ${reason.error.message}`)}`);
		} else if (reason !== void 0 && reason.kind === "aborted") {
			io.out(`  ${wrap("yellow", "✖ turn aborted")}`);
		}
	}
}

function apply(ctx) {
	const exit = ctx.get("appExit");
	if (exit === void 0) throw new Error("tui-runner: the launcher must provide ctx.appExit before the tree mounts");
	const startup = ctx.get(TUI_STARTUP_SERVICE);
	if (startup === void 0) throw new Error("tui-runner: tuiStartup service missing (tui-startup failed?)");
	const io = {
		out: (text) => process.stdout.write(`${text}\n`),
		err: (text) => process.stderr.write(`${text}\n`),
		exit
	};
	run(ctx, startup, io).catch((error) => {
		io.err(`dsh: ${error instanceof Error ? error.message : String(error)}`);
		exit(1);
	});
}

export { apply, inject, name };
