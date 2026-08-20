#!/usr/bin/env node
/**
 * `deepseek` — DeepSeek Harness interactive terminal launcher.
 *
 * Boots the `tui` profile (`dsh --profile tui`) and keeps the harness engine up
 * to date: on launch it throttles a registry check and, when a newer
 * `@deepseek-ai/dsh` exists, upgrades the global install AND the tui profile's
 * plugin dependencies before running. `deepseek update` forces that upgrade.
 *
 * When shipped as the `dsh-tui-easy` npm package, this file also bootstraps the
 * bundled tui profile into `%DSH_HOME%\profiles\tui` on first run, so
 * `npm install -g dsh-tui-easy` → `deepseek` works with no extra setup.
 *
 * Launcher-owned tokens (everything else is passed through to the tui app):
 *   update | --update | -u    upgrade and exit
 *   version | --version | -V  print the installed version
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DSH_PKG = "@deepseek-ai/dsh";
const PROFILE = "tui";

/** The tui profile source, shipped next to this launcher inside the npm package. */
const bundledProfile = join(here, "..", "profile");

/**
 * Locate the global `@deepseek-ai/dsh` install by walking up from this file.
 * Works both when the launcher sits directly in the npm prefix root (local
 * copy: `<prefix>/deepseek.mjs`) and when it is installed as a package
 * (`<prefix>/node_modules/<pkg>/launcher/deepseek.mjs`).
 */
/**
 * Walk up from each candidate root looking for the first existing path joined
 * from `...segments`. Roots are the launcher's own directory and the Node
 * install directory — the latter keeps resolution working when `npm install
 * -g .` symlinks the package to a location outside the global prefix.
 */
function findUp(roots, ...segments) {
	for (const start of roots) {
		let cur = start;
		for (;;) {
			const candidate = join(cur, ...segments);
			if (existsSync(candidate)) return candidate;
			const parent = dirname(cur);
			if (parent === cur) break;
			cur = parent;
		}
	}
	return null;
}

/** Candidate roots: the launcher dir (possibly a symlink target) and Node's dir. */
const SEARCH_ROOTS = [here, dirname(process.execPath)];

function findDshPkgDir() {
	const d = findUp(SEARCH_ROOTS, "node_modules", "@deepseek-ai", "dsh");
	return d && existsSync(join(d, "package.json")) ? d : null;
}

/** Locate the global npm CLI, independently of whether dsh is installed yet. */
function findNpmCli() {
	return findUp(SEARCH_ROOTS, "node_modules", "npm", "bin", "npm-cli.js");
}

const npmCli = findNpmCli();

/** Re-resolve on demand (dsh may be installed *after* this process starts). */
function getDshPkgDir() {
	return findDshPkgDir();
}

function getDshBin() {
	const d = getDshPkgDir();
	return d ? join(d, "lib", "bin.js") : null;
}

/** Packages the tui profile's own plugins import; kept in lockstep with dsh. */
const PROFILE_DEPS = [
	"commander",
	"@deepseek-ai/dsh-cmdline",
	"@deepseek-ai/dsh-agent",
	"@deepseek-ai/dsh-llm",
	"@deepseek-ai/dsh-session"
];

const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || "", ".dsh");
const profileDir = join(home, "profiles", PROFILE);
const stateFile = join(home, "deepseek-update-state.json");

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function installedVersion() {
	const d = getDshPkgDir();
	if (!d) return null;
	const manifest = readJson(join(d, "package.json"));
	return manifest && typeof manifest.version === "string" ? manifest.version : null;
}

/** Resolve the npm registry from env or the user's .npmrc (no shell spawn). */
function resolveRegistry() {
	if (process.env.npm_config_registry) return process.env.npm_config_registry;
	try {
		const userNpmrc = join(process.env.USERPROFILE || process.env.HOME || "", ".npmrc");
		const m = /^registry\s*=\s*(\S+)/m.exec(readFileSync(userNpmrc, "utf8"));
		if (m) return m[1];
	} catch {
		/* no user .npmrc */
	}
	return "https://registry.npmjs.org";
}

async function fetchLatest(registry) {
	const url = `${registry.replace(/\/+$/, "")}/${DSH_PKG.replace("/", "%2F")}`;
	const res = await fetch(url, {
		signal: AbortSignal.timeout(15_000),
		headers: { accept: "application/json" }
	});
	if (!res.ok) return null;
	const data = await res.json();
	return typeof data?.["dist-tags"]?.latest === "string" ? data["dist-tags"].latest : null;
}

/** Latest published version, via plain HTTPS (no child process). */
async function latestVersion() {
	const candidates = [...new Set([
		resolveRegistry(),
		"https://registry.npmmirror.com",
		"https://registry.npmjs.org"
	])];
	for (const registry of candidates) {
		try {
			const version = await fetchLatest(registry);
			if (version) return version;
		} catch {
			/* try the next registry */
		}
	}
	return null;
}

/** Compare two semver-ish strings (handles 0.1.0-rc.N). Returns -1/0/1. */
function compareVersions(a, b) {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	if (!pa || !pb) return 0;
	for (let i = 0; i < 3; i += 1) {
		if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
	}
	if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
	if (pa.pre.length === 0) return 1; // release > prerelease
	if (pb.pre.length === 0) return -1;
	const len = Math.max(pa.pre.length, pb.pre.length);
	for (let i = 0; i < len; i += 1) {
		const x = pa.pre[i];
		const y = pb.pre[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const nx = Number(x);
		const ny = Number(y);
		if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
			if (nx !== ny) return nx > ny ? 1 : -1;
		} else if (x < y) return -1;
		else if (x > y) return 1;
	}
	return 0;
}

function parseVersion(text) {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(text).trim());
	if (!m) return null;
	return {
		nums: [Number(m[1]), Number(m[2]), Number(m[3])],
		pre: m[4] ? m[4].split(".") : []
	};
}

/** Run npm via node + npm-cli.js — no shell, so the parent's stdin is untouched. */
function runNpm(args, opts = {}) {
	if (!npmCli || !existsSync(npmCli)) {
		console.error("[deepseek] npm CLI not found; cannot run npm.");
		return 1;
	}
	const res = spawnSync(process.execPath, [npmCli, ...args], {
		stdio: ["ignore", "inherit", "inherit"],
		...opts
	});
	if (res.error) {
		console.error(`[deepseek] failed to run npm: ${res.error.message}`);
		return 1;
	}
	return res.status ?? 1;
}

/** Copy `src` to `dest` when dest is missing or older than src. Returns true if copied. */
function copyIfNewer(src, dest) {
	if (!existsSync(src)) return false;
	if (!existsSync(dest) || statSync(src).mtimeMs > statSync(dest).mtimeMs) {
		copyFileSync(src, dest);
		return true;
	}
	return false;
}

/**
 * Install the bundled tui profile into `%DSH_HOME%\profiles\tui` (the npm
 * package is the source of truth). Returns true when profile files changed and
 * its plugin deps should be (re)installed.
 */
function ensureProfile() {
	const srcPkg = join(bundledProfile, "package.json");
	if (!existsSync(srcPkg)) return false; // standalone local copy: nothing bundled
	mkdirSync(join(profileDir, "lib"), { recursive: true });
	let changed = false;
	changed = copyIfNewer(join(bundledProfile, "package.json"), join(profileDir, "package.json")) || changed;
	changed = copyIfNewer(join(bundledProfile, "cordis.patch.yml"), join(profileDir, "cordis.patch.yml")) || changed;
	const libDir = join(bundledProfile, "lib");
	if (existsSync(libDir)) {
		for (const f of readdirSync(libDir)) {
			const src = join(libDir, f);
			if (statSync(src).isFile()) {
				changed = copyIfNewer(src, join(profileDir, "lib", f)) || changed;
			}
		}
	}
	return changed;
}

/** Rewrite the tui profile's plugin deps to match the installed dsh versions. */
function syncProfileDeps() {
	const d = getDshPkgDir();
	if (!d) return;
	const dshManifest = readJson(join(d, "package.json"));
	const profileManifest = readJson(join(profileDir, "package.json")) || {};
	const deps = {};
	for (const dep of PROFILE_DEPS) {
		const range = dshManifest?.dependencies?.[dep] ?? dshManifest?.devDependencies?.[dep];
		if (range) deps[dep] = range;
	}
	profileManifest.dependencies = deps;
	writeJson(join(profileDir, "package.json"), profileManifest);
}

/** Upgrade the global dsh install and the profile's plugin deps. */
function doUpdate() {
	console.error(`[deepseek] updating ${DSH_PKG} to latest…`);
	if (runNpm(["install", "-g", `${DSH_PKG}@latest`]) !== 0) {
		console.error("[deepseek] global update failed; keeping the current install.");
		return false;
	}
	syncProfileDeps();
	if (runNpm(["install", "--no-fund", "--no-audit"], { cwd: profileDir }) !== 0) {
		console.error("[deepseek] profile dependency update failed; continuing anyway.");
	}
	return true;
}

/** Throttled auto-update. Opt out with DEEPSEEK_AUTO_UPDATE=0/off/false/no. */
async function maybeAutoUpdate() {
	const disabled = /^(0|false|off|no)$/i.test(String(process.env.DEEPSEEK_AUTO_UPDATE || ""));
	if (disabled) return;

	const dshBinPath = getDshBin();
	if (!dshBinPath || !existsSync(dshBinPath)) {
		console.error(`[deepseek] ${DSH_PKG} is not installed; installing…`);
		doUpdate();
		writeJson(stateFile, { lastCheck: Date.now() });
		return;
	}

	const hours = Number(process.env.DEEPSEEK_UPDATE_INTERVAL_HOURS);
	const intervalMs = (Number.isFinite(hours) && hours >= 0 ? hours : 12) * 3_600_000;
	const state = readJson(stateFile) || {};
	if (Date.now() - (Number(state.lastCheck) || 0) < intervalMs) return;

	writeJson(stateFile, { lastCheck: Date.now() });
	const installed = installedVersion();
	const latest = await latestVersion();
	if (!installed || !latest) return;
	if (compareVersions(latest, installed) > 0) {
		console.error(`[deepseek] update available: ${installed} → ${latest}`);
		doUpdate();
	}
}

/**
 * Run the dsh bin as a child process with stdio inherited, so its terminal
 * (raw mode, Ctrl+C handling) and stdin work exactly as `dsh` does directly.
 */
function launch(args) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [getDshBin(), "--profile", PROFILE, ...args], { stdio: "inherit" });
		// Survive console Ctrl+C (delivered to the whole foreground group, so the
		// child also receives it); forward an explicit SIGTERM to the child.
		process.on("SIGINT", () => {});
		process.on("SIGTERM", () => {
			if (!child.killed) child.kill("SIGTERM");
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			resolve(code ?? 0);
		});
	});
}

async function main() {
	const args = process.argv.slice(2);
	const first = args[0];

	if (first === "update" || first === "--update" || first === "-u") {
		process.exit(doUpdate() ? 0 : 1);
	}
	if (first === "version" || first === "--version" || first === "-V") {
		const version = installedVersion();
		console.log(version ? `deepseek ${version}` : "deepseek (not installed)");
		process.exit(0);
	}

	// Bootstrap the bundled profile before the harness so a fresh machine has the
	// profile files in place before `syncProfileDeps` runs inside the update path.
	const profileChanged = ensureProfile();
	await maybeAutoUpdate();
	// Reinstall profile deps on a fresh bootstrap or when the bundled source changed.
	if (profileChanged || !existsSync(join(profileDir, "node_modules"))) {
		syncProfileDeps();
		if (runNpm(["install", "--no-fund", "--no-audit"], { cwd: profileDir }) !== 0) {
			console.error("[deepseek] profile dependency install failed; continuing anyway.");
		}
	}

	const dshBinPath = getDshBin();
	if (!dshBinPath || !existsSync(dshBinPath)) {
		console.error(`[deepseek] ${DSH_PKG} is still not installed — run \`deepseek update\` or \`npm install -g ${DSH_PKG}\`.`);
		process.exit(1);
	}
	process.exit(await launch(args));
}

await main();
