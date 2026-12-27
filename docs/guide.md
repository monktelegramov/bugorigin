# BugOrigin 0.1 guide

## Installation

The root package is an ESM CLI and library. Use a supported [Node LTS](https://nodejs.org/en/about/previous-releases) (tested with 26.14.0), Git with worktree and bisect, and Chromium installed by the pinned Playwright 1.66.1. From a source archive, follow the [quick start](../README.md). For an isolated package installation, in a new directory run

```sh
npm install --no-save ./bugorigin-0.1.0.tgz
npx --no-install playwright install chromium
npx --no-install bugorigin doctor
```

Invoke the installed CLI from the **root** of the repository under investigation. Use an absolute path to the executable if it lives elsewhere. No background service starts automatically. Do not install dependencies into a checkout being measured unless that is part of the reviewed setup.

## Project settings

`bugorigin init` creates bugorigin.json without overwriting existing configuration. A typical synthetic project might use

```json
{
  "url": "http://127.0.0.1:4179",
  "start": ["node", "server.mjs", "4179"],
  "build": ["node", "scripts/prepare.mjs"],
  "values": ["SAVE20"],
  "attempts": 2,
  "settle": 450,
  "timeout": 30000,
  "capture": false,
  "mask": ["[data-customer]"],
  "patch": false
}
```

- Remove build if unnecessary. Each probe receives a new checkout **without node_modules**. Your optional build program must prepare locked dependencies and compile assets if needed. No automatic installs. Use a cross-platform Node launcher. Commands are executable/argument arrays and run without a shell. Windows .cmd shims cannot be launched directly. The server must stay in the foreground on the specified free loopback port. Background daemons are unsupported.
- Only a small environment allowlist is forwarded. Browser requests outside the configured origin are routed away by Playwright where supported. This does not isolate a malicious process or prevent all network access. Read [SECURITY.md](../SECURITY.md).
- Attempts range from 2 to 6. Settle is 100–10000 ms before sampling and the second sample follows within 300 ms. Choose a delay appropriate to the app. Timeout is 1000–600000 ms per build or readiness phase. Capture stores masked PNGs at recording start/end and the first attempt of each probe. Patch includes a filtered, truncated diff. Both settings default to false.

## Commands

| Command | Behavior |
| --- | --- |
| `init [--url URL] [--start JSON]` | Create a local config. Start expects a JSON argv array. |
| `doctor` | Check Node, Git, Chromium and the configured project launcher. |
| `demo` | Build and investigate a local shop, then prove a repair. |
| `record cart --trust [--path /cart] [--terminal]` | Separate app and assertion tabs, or terminal check prompts. |
| `replay cart --trust` | Check the current files, including uncommitted changes. |
| `minimize cart --good A --bad B --trust` | Validate the endpoints and write cart-min on success. |
| `hunt --case cart --good A --bad B --trust` | Minimize and bisect committed versions. Supports --run ID, --resume and --no-minimize. |
| `report cart` | Regenerate .bugorigin/cart.html from the run JSON. |
| `export cart-min --format playwright` | Create .bugorigin/cart-min.spec.mjs. |
| `mcp` | Start a stdio server with execution disabled unless --trust is supplied at startup. |

`doctor` checks whether it can find the program in `start[0]` without running it. A `launcher` of `found` only confirms executable lookup. Scripts, arguments and server readiness are not checked. Without a configuration, `launcher` is `not configured` and the other checks still run.

A missing program sets `launcher` to `missing`. Independently, `chromium` reports a version, `missing` for an absent installation or `unavailable` for a failed launch with an installed browser. Either failure returns exit code 2. Use `bugorigin doctor --json` to read both results.

Case and run names are simple identifiers. Local data lives under .bugorigin/{cases,recordings,runs,cache}. Choose unique names. Reusing an output ID replaces that local report. Preserve the case, config and environment for reproducibility.

Use --json for results. Progress goes to stderr in interactive mode. Exit codes are 0 for success or confirmed hunt, 1 for an observed replay mismatch, 2 for usage/configuration/launch failures, 3 for inconclusive or skipped verification, 130 for cancellation. SIGINT or --limit 1800 requests cancellation. A synchronous Git call or demo test runner can finish before cancellation takes effect. An interrupted hunt saves partial evidence. Repeat the command with --resume to reuse completed GOOD/BAD probes keyed by SHA, scenario, configuration, root, browser, OS, Node and tool version. Endpoints and the final boundary are always fresh. This rebuilds the search from observations. Clear the case cache after changing any external state.

## Public case format

Version 1 uses [JSON Schema](case.schema.json) plus runtime safety refinements. Record with the installed browser to obtain its exact version. Example from the demo

```json
{
  "version": 1,
  "browser": "161.0.8219.4",
  "start": "/",
  "steps": [
    {"action":"click","target":"testid=cart"},
    {"action":"fill","target":"testid=code","value":"SAVE20"},
    {"action":"click","target":"role=button|Apply"}
  ],
  "check": {"kind":"text","target":"testid=total","expected":"$96.00"},
  "fixtures": []
}
```

Additional steps are goto with path, scroll with integer x/y and press with target and key. Locators are `testid=identifier`, `role=button|Accessible name` or `css=#element`. Only paths without query or fragment are stored. Use direct synthetic fixture bodies such as `{"path":"/api/stock","status":200,"body":"{\"count\":3}"}`. Interception matches the same-origin path exactly for all methods. It never records network bodies. Do not mock the endpoint whose actual status you want to measure.

| kind | Required fields | Interpretation |
| --- | --- | --- |
| text | target, expected | Trimmed inner text of one visible target |
| visible / hidden | target, anchor | Explicit visibility expectation inside a loaded state. Provide a separate stable visible anchor. |
| counter | target, delta | Signed integer change from the initial page |
| url | path | Exact final pathname |
| status | path, status | Last observed matching response |
| visual | target, sha256 | Exact hash of a masked PNG region. Choose baseline in the recorder on a reviewed good version to create it. |

One case has one terminal assertion. The runtime fixes viewport at 1280×800, en-US, UTC, reduced motion and blocked service workers. Use consistent fonts and OS for exact PNG equality. Missing action locators, text targets or required anchors produce SKIP. With an explicit visibility check, absence of the subject itself can be meaningful once the anchor exists. A changed selector can still confound this check.

## CI test

Install `playwright@1.66.1` in the test project and its Chromium build. Copy the exported spec into a Playwright test directory. Start your server, then run

```sh
BUGORIGIN_URL=http://127.0.0.1:4179 npx playwright test tests/cart-min.spec.mjs
```

In PowerShell set `$env:BUGORIGIN_URL='http://127.0.0.1:4179'` before the command. Keep the spec unchanged across the repair. The generated test uses playwright/test and fails on a skipped or inconclusive observation as well as a mismatch. Inspect the failure reason before attributing a regression.

## JavaScript and agents

The root ESM entry exports Scenario, Config, Check, env, validate, classify, minimize, record, replay, hunt, spec and html. Parse inputs with Scenario.parse and Config.parse before execution. See [types](../packages/core/model.ts), [hunt options](../packages/git/hunt.ts) and [the demo](../packages/cli/demo.ts). Example

```js
import { Config, Scenario, spec, validate } from 'bugorigin'
const cfg = Config.parse(settings)
const scenario = Scenario.parse(recording)
validate(scenario, cfg)
const testSource = spec(scenario, cfg)
```

Run `bugorigin mcp` in the project root. Only get_report works without startup trust. For a reviewed repository the owner can explicitly configure `bugorigin mcp --trust`. The client cannot grant itself this flag. Tools use stdio and plain JSON text results.

| MCP tool | Input |
| --- | --- |
| import_case | name and json, a serialized synthetic case. Refuses overwrite. |
| replay, verify_fix | name |
| hunt | name, good, bad as hex commit IDs |
| get_report | name of a local run |
| export_test | name, returns a relative file path |

For Codex, configure a project-specific MCP server with command `bugorigin`, args `["mcp"]` and the target working directory. For Claude Code, in that repository run `claude mcp add --transport stdio bugorigin -- bugorigin mcp`. Use the absolute CLI path if needed. Copy [the skill directory](../skills/bugorigin) into the project's .agents/skills/ or .claude/skills/ after review. The actual recording session is human-operated. Agents can import an existing scenario and run the investigation. No raw screenshots, test values or Git patches are included in normal MCP responses.

## Limits

This release targets simple foreground Node servers and trusted linear histories. No managed sandbox, dependency cache, database reset, external authentication, cross-origin flows, popup handling, nested-frame recording or full accessibility tree capture. Recorder navigation is best effort around SPA redirects. Check generated steps before use. The single-transition assumption fails for repeated fixes and reintroductions. Stable wrong observations can arise from slow asynchronous rendering. Change the settle interval or add a stronger check. Caches and raw local evidence are not automatically expired. Close background tasks before removing disposable run data.
