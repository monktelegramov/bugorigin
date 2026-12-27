import {
	spawn,
	spawnSync,
	execFileSync,
	type ChildProcess,
} from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
	accessSync,
	constants,
	statSync,
	mkdtempSync,
	rmSync,
	realpathSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Settings } from "../core/model";

export function git(root: string, ...args: string[]) {
	try {
		return execFileSync(
			"git",
			[
				"-c",
				"core.hooksPath=/dev/null",
				"-c",
				"advice.detachedHead=false",
				...args,
			],
			{
				cwd: root,
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
				encoding: "utf8",
				timeout: 30000,
				maxBuffer: 4_000_000,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
			},
		).trim();
	} catch {
		throw Error("Git " + args[0] + " failed");
	}
}
export function resolveRef(root: string, s: string) {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_./~-]{0,150}$/.test(s) || s.includes(".."))
		throw Error("Unsafe revision");
	return git(
		root,
		"rev-parse",
		"--verify",
		"--end-of-options",
		s + "^{commit}",
	);
}
export async function worktree<T>(
	root: string,
	sha: string,
	fn: (dir: string) => Promise<T>,
) {
	const base = mkdtempSync(join(realpathSync(tmpdir()), "bo-")),
		dir = join(base, "checkout");
	let added = false;
	try {
		git(root, "worktree", "add", "--detach", dir, sha);
		added = true;
		return await fn(dir);
	} finally {
		try {
			if (added) git(root, "worktree", "remove", "--force", dir);
		} finally {
			rmSync(base, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 120,
			});
		}
	}
}
export function restrictedEnv() {
	const env: NodeJS.ProcessEnv = { CI: "1", BROWSER: "none" };
	for (const key of [
		"PATH",
		"SystemRoot",
		"COMSPEC",
		"PATHEXT",
		"TEMP",
		"TMP",
		"TMPDIR",
		"HOME",
		"USERPROFILE",
		"LOCALAPPDATA",
		"APPDATA",
		"LANG",
		"WINDIR",
		"SystemDrive",
	])
		if (process.env[key]) env[key] = process.env[key];
	return env;
}
const executable = (name: string) =>
	name === "node" ? process.execPath : name;

// Match start's shell-free lookup. Never run a project's command as a probe.
export function launcherAvailable(dir: string, name: string) {
	const file = executable(name);
	const windows = process.platform === "win32";
	const explicit = file.includes("/") || (windows && /[\\:]/.test(file));
	const dirs = explicit
		? [dir]
		: (process.env.PATH ?? "/usr/bin:/bin").split(delimiter);
	if (windows && !explicit) dirs.unshift(dir);
	// Node spawns Windows programs directly, without cmd.exe or PATHEXT.
	const names =
		windows && !/\.(exe|com)$/i.test(file)
			? [file + ".com", file + ".exe"]
			: [file];
	for (const folder of dirs) {
		const base = windows ? folder.replace(/^"(.*)"$/, "$1") : folder;
		for (const candidate of names) {
			const path = resolve(dir, base, candidate);
			try {
				if (!statSync(path).isFile()) continue;
				accessSync(path, constants.X_OK);
				return true;
			} catch {
				// Missing or inaccessible entries do not rule out later matches.
			}
		}
	}
	return false;
}
export function start(dir: string, cmd: string[]) {
	const child = spawn(executable(cmd[0]), cmd.slice(1), {
		cwd: dir,
		shell: false,
		windowsHide: true,
		stdio: "ignore",
		env: restrictedEnv(),
		detached: process.platform !== "win32",
	});
	let failed = false;
	child.on("error", () => {
		failed = true;
	});
	return { child, failed: () => failed };
}
export async function killTree(child: ChildProcess) {
	if (!child.pid) return;
	if (process.platform === "win32") {
		if (child.exitCode === null && child.signalCode === null)
			spawnSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], {
				windowsHide: true,
				stdio: "ignore",
				timeout: 6000,
			});
	} else {
		try {
			process.kill(-child.pid, "SIGTERM");
			await delay(60);
			process.kill(-child.pid, "SIGKILL");
		} catch {
			/* exited */
		}
	}
}
async function ready(url: string) {
	try {
		await fetch(url, {
			signal: AbortSignal.timeout(600),
			redirect: "manual",
		}).then((r) => r.body?.cancel());
		return true;
	} catch {
		return false;
	}
}
export async function serve<T>(
	dir: string,
	cfg: Settings,
	signal: AbortSignal,
	run: () => Promise<T>,
) {
	signal.throwIfAborted();
	if (await ready(cfg.url)) throw Error("Port already in use");
	if (cfg.build) {
		const job = start(dir, cfg.build),
			until = Date.now() + cfg.timeout;
		try {
			while (
				job.child.exitCode === null &&
				!job.failed() &&
				Date.now() < until
			) {
				await delay(80, undefined, { signal });
			}
			if (job.child.exitCode !== 0) throw Error("Build failed or timed out");
		} finally {
			await killTree(job.child);
		}
	}
	const job = start(dir, cfg.start),
		until = Date.now() + cfg.timeout;
	try {
		while (!(await ready(cfg.url))) {
			if (job.failed() || job.child.exitCode !== null || Date.now() > until)
				throw Error("Server failed or timed out");
			await delay(80, undefined, { signal });
		}
		signal.throwIfAborted();
		const result = await run();
		if (job.failed() || job.child.exitCode !== null)
			throw Error("Server exited");
		return result;
	} finally {
		await killTree(job.child);
	}
}
