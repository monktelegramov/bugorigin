#!/usr/bin/env node
import { editor } from "../recorder/editor";
import { Command } from "commander";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { chromium, type Page } from "playwright";
import { ZodError } from "zod";
import {
	local,
	caseFile,
	Config,
	Scenario,
	save,
	read,
	identifier,
	validate,
	type Step,
	type Report,
} from "../core/model";
import { record, replay } from "../recorder";
import { git, launcherAvailable, serve } from "../git/process";
import { hunt } from "../git/hunt";
import { html, spec } from "../reporter";
import { demo } from "./demo";
import { mcp } from "./mcp";
const root = process.cwd(),
	configFile = () => local(root, "bugorigin.json");
const config = () => Config.parse(read(configFile()));
const get = (name: string) => Scenario.parse(read(caseFile(root, name)));
const runFile = (name: string) =>
	local(root, ".bugorigin/runs/" + identifier(name) + ".json");
const ctrl = new AbortController();
process.once("SIGINT", () => ctrl.abort());
process.once("SIGTERM", () => ctrl.abort());
const cli = new Command()
	.exitOverride((e) => process.exit(e.exitCode === 0 ? 0 : 2))
	.name("bugorigin")
	.description("Record the bug. Find the commit. Prove the fix.")
	.version("0.1.0")
	.option("--json", "machine-readable result")
	.option(
		"--trust",
		"execute reviewed project commands and revisions on this host",
	)
	.option("--limit <seconds>", "cancel long investigations", "1800");
const progress = (s: string) => {
	if (!cli.opts().json) console.error(s);
};
const signal = ctrl.signal;
const emit = (value: unknown) =>
	console.log(JSON.stringify(value, null, cli.opts().json ? 0 : 2));
const trusted = () => {
	if (!cli.opts().trust)
		throw Error(
			"Host execution is disabled. Review commands and all revisions before --trust.",
		);
};
async function ask(page: Page, steps: Step[]) {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	const q = (s: string) => rl.question(s + " ", { signal });
	const closed = () => ctrl.abort();
	page.once("close", closed);
	try {
		await q("Reproduce the bug. Press Enter here when finished.");
		progress(
			steps
				.map(
					(s, i) =>
						i + 1 + ". " + s.action + ("target" in s ? " " + s.target : ""),
				)
				.join("\n"),
		);
		const kind = await q(
			"Check [text / visible / hidden / counter / url / status / visual / baseline]:",
		);
		if (kind === "url") return { kind, path: await q("Expected path:") };
		if (kind === "status")
			return {
				kind,
				path: await q("Request path:"),
				status: Number(await q("Expected HTTP status:")),
			};
		const target = await q(
			"Locator (testid=total, role=button|Apply, css=#total):",
		);
		if (kind === "baseline") return { kind, target };
		if (kind === "visual")
			return { kind, target, sha256: await q("Reference SHA-256:") };
		if (kind === "text")
			return { kind, target, expected: await q("Expected exact text:") };
		if (kind === "counter")
			return {
				kind,
				target,
				delta: Number(await q("Expected numeric change:")),
			};
		return {
			kind,
			target,
			anchor: await q("Stable visible container locator:"),
		};
	} finally {
		page.off("close", closed);
		rl.close();
	}
}
cli
	.command("init")
	.description("Write a local configuration")
	.option("--url <origin>", "loopback origin", "http://127.0.0.1:3000")
	.option("--start <json>", "argv array", '["node","server.mjs"]')
	.action((o) => {
		if (existsSync(configFile())) throw Error("bugorigin.json already exists");
		save(
			configFile(),
			Config.parse({ url: o.url, start: JSON.parse(o.start) }),
		);
		emit({
			file: "bugorigin.json",
			next: "Review commands, synthetic values and .gitignore before recording.",
		});
	});
cli
	.command("doctor")
	.description("Check Git, Node, Chromium and the configured project launcher")
	.action(async () => {
		const cfg = existsSync(configFile()) ? config() : undefined;
		const launcher = !cfg
			? "not configured"
			: launcherAvailable(root, cfg.start[0])
				? "found"
				: "missing";
		const browser = await chromium.launch().catch(() => undefined);
		try {
			emit({
				node: process.version,
				platform: process.platform,
				git: git(root, "--version"),
				chromium:
					browser?.version() ??
					(existsSync(chromium.executablePath()) ? "unavailable" : "missing"),
				config: cfg ? true : "missing",
				launcher,
			});
			if (!browser || launcher === "missing") process.exitCode = 2;
		} finally {
			await browser?.close();
		}
	});
cli
	.command("demo")
	.description("Build a disposable 36-commit shop and prove its repair")
	.action(async () => emit(await demo(root, signal, progress)));
cli
	.command("record [name]")
	.description("Start the configured server and record Chromium actions")
	.option("--terminal", "edit checks in the terminal")
	.option("--path <path>", "initial route", "/")
	.action(async (name = "case", o) => {
		trusted();
		const cfg = config(),
			file = caseFile(root, name);
		if (existsSync(file)) throw Error("Choose a new case name");
		const data = await serve(root, cfg, signal, () =>
			record(cfg, signal, o.terminal ? ask : editor, false, o.path),
		);
		save(file, data.scenario);
		save(
			local(root, ".bugorigin/recordings/" + name + ".json"),
			data.recording,
		);
		emit({
			name,
			steps: data.scenario.steps.length,
			check: data.scenario.check,
		});
	});
cli
	.command("replay <name>")
	.description("Verify the working directory against a case")
	.action(async (name) => {
		trusted();
		const cfg = config(),
			c = get(name);
		const browser = await chromium.launch();
		try {
			const r = await serve(root, cfg, signal, () =>
				replay(browser, c, cfg, signal),
			);
			save(local(root, ".bugorigin/replay-" + identifier(name) + ".json"), r);
			emit({ ...r, trials: r.trials.map((t) => ({ ...t, frame: undefined })) });
			process.exitCode = r.state === "GOOD" ? 0 : r.state === "BAD" ? 1 : 3;
		} finally {
			await browser.close();
		}
	});
for (const onlyMin of [true, false]) {
	const cmd = cli
		.command(onlyMin ? "minimize <name>" : "hunt")
		.description(
			onlyMin
				? "Shrink the case on both endpoints"
				: "Verify and bisect a regression",
		);
	if (!onlyMin)
		cmd
			.requiredOption("--case <name>")
			.option("--no-minimize", "use the recorded steps as-is");
	cmd
		.requiredOption("--good <ref>")
		.requiredOption("--bad <ref>")
		.option("--run <id>", "report name")
		.option("--resume", "reuse matching successful observations")
		.action(async (...args) => {
			trusted();
			const o = args[onlyMin ? 1 : 0],
				name = onlyMin ? args[0] : o.case,
				id = identifier(o.run || name);
			const rec = local(
				root,
				".bugorigin/recordings/" + identifier(name) + ".json",
			);
			const r = await hunt({
				root,
				cfg: config(),
				c: get(name),
				good: o.good,
				bad: o.bad,
				id,
				signal,
				progress,
				onlyMin,
				noMin: o.minimize === false,
				resume: o.resume,
				trust: true,
				recording: existsSync(rec) ? read(rec) : undefined,
			});
			if (r.found || r.phase === "Minimized")
				save(caseFile(root, name + "-min"), r.scenario);
			save(local(root, ".bugorigin/" + id + ".html"), html(r));
			emit({
				id,
				state: r.phase,
				found: r.found,
				parent: r.parent,
				candidates: r.candidates,
				steps: r.scenario.steps.length,
				note: r.note,
			});
			if (!r.found && r.phase !== "Minimized") process.exitCode = 3;
		});
}
cli
	.command("report <run>")
	.description("Build a standalone interactive Studio report")
	.action((id) => {
		const r: Report = read(runFile(id));
		r.scenario = Scenario.parse(r.scenario);
		const file = local(root, ".bugorigin/" + id + ".html");
		save(file, html(r));
		emit({ file });
	});
cli
	.command("export <name>")
	.description("Write a standalone Playwright spec")
	.option("--format <format>", "playwright", "playwright")
	.action((name, o) => {
		if (o.format !== "playwright") throw Error("Expected playwright");
		const c = get(name),
			cfg = config();
		validate(c, cfg);
		const file = local(root, ".bugorigin/" + name + ".spec.mjs");
		save(file, spec(c, cfg));
		emit({ file });
	});
cli
	.command("mcp")
	.description("Serve local tools over stdio")
	.action(async () => mcp(root, !!cli.opts().trust));
cli.hook("preAction", (_, cmd) => {
	const limit = Number(cli.opts().limit);
	if (!Number.isFinite(limit) || limit < 1 || limit > 86400)
		throw Error("Invalid time limit");
	if (cmd.name() !== "mcp")
		setTimeout(() => ctrl.abort(), limit * 1000).unref();
});
try {
	await cli.parseAsync();
} catch (e) {
	const message =
		e instanceof ZodError
			? "Invalid field: " + e.issues.map((i) => i.path.join(".")).join(", ")
			: e instanceof SyntaxError
				? "Invalid JSON"
				: e instanceof Error && "code" in e
					? "Check project files and installed dependencies"
					: e instanceof Error
						? e.message
						: "Unknown error";
	console.error(
		JSON.stringify({ error: signal.aborted ? "Cancelled" : message }),
	);
	process.exitCode = signal.aborted ? 130 : 2;
}
