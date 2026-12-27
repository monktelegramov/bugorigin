import { expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launcherAvailable } from "../packages/git/process";

function doctor(start?: string[], missingBrowser = false) {
	const cwd = mkdtempSync(join(tmpdir(), "bo-doctor-"));
	try {
		if (start)
			writeFileSync(
				join(cwd, "bugorigin.json"),
				JSON.stringify({ url: "http://127.0.0.1:3000", start }),
			);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			BO_DOCTOR_VALUE: "hidden-env-value",
		};
		if (missingBrowser) env.PLAYWRIGHT_BROWSERS_PATH = join(cwd, "empty");
		const result = spawnSync(
			process.execPath,
			[resolve("dist/cli.mjs"), "doctor", "--json"],
			{ cwd, env, encoding: "utf8", timeout: 30000 },
		);
		expect(result.stderr).toBe("");
		expect(result.stdout).not.toContain("private-argument");
		expect(result.stdout).not.toContain("hidden-env-value");
		expect(result.stdout).not.toContain(JSON.stringify(cwd).slice(1, -1));
		expect(existsSync(join(cwd, "started"))).toBe(false);
		return { code: result.status, ...JSON.parse(result.stdout) };
	} finally {
		rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
	}
}

it("keeps doctor usable outside a project", () => {
	expect(doctor()).toMatchObject({
		code: 0,
		config: "missing",
		launcher: "not configured",
	});
}, 35000);

it.each(["./tools/missing-linux", ".\\tools\\missing-windows.exe"])(
	"reports a missing launcher (%s) separately from Chromium",
	(program) => {
		expect(doctor([program, "private-argument"])).toMatchObject({
			code: 2,
			config: true,
			launcher: "missing",
			chromium: expect.stringMatching(/^\d+\./),
		});
	},
	35000,
);

it("checks the launcher even without Chromium and never runs it", () => {
	const start = ["node", "-e", "require('fs').writeFileSync('started','')"];
	expect(doctor(start, true)).toMatchObject({
		code: 2,
		launcher: "found",
		chromium: "missing",
	});
}, 35000);

it("reports both missing programs in one result", () => {
	expect(doctor(["bo-missing-launcher"], true)).toMatchObject({
		code: 2,
		launcher: "missing",
		chromium: "missing",
	});
}, 35000);

it("searches PATH for bare names but not explicit paths", () => {
	const dir = mkdtempSync(join(tmpdir(), "bo-tools-"));
	try {
		const windows = process.platform === "win32";
		const file = join(dir, windows ? "example tool.exe" : "example tool");
		writeFileSync(file, "", { mode: 0o755 });
		vi.stubEnv("PATH", dir);
		expect(launcherAvailable(dir, "./example tool")).toBe(true);
		expect(launcherAvailable(process.cwd(), "example tool")).toBe(true);
		expect(launcherAvailable(process.cwd(), "./example tool")).toBe(false);
		expect(launcherAvailable(dir, dir)).toBe(false);
		writeFileSync(join(dir, "other.cmd"), "", { mode: 0o644 });
		expect(launcherAvailable(dir, "other.cmd")).toBe(false);
	} finally {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	}
});
