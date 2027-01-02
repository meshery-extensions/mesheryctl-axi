<p align="center"><a href="https://meshery.io"><picture>
 <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/meshery/meshery/master/.github/assets/images/readme/meshery-logo-light-text-side.svg">
 <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/meshery/meshery/master/.github/assets/images/readme/meshery-logo-dark-text-side.svg">
<img src="https://raw.githubusercontent.com/meshery/meshery/master/.github/assets/images/readme/meshery-logo-dark-text-side.svg"
alt="Meshery Logo" width="50%" /></picture></a></p>

<p align="center">
<a href="https://www.npmjs.com/package/mesheryctl-axi" alt="npm version">
  <img src="https://img.shields.io/npm/v/mesheryctl-axi?color=informational" /></a>
<a href="https://github.com/meshery-extensions/mesheryctl-axi/actions/workflows/node-checks.yml" alt="Node Checks">
  <img src="https://img.shields.io/github/actions/workflow/status/meshery-extensions/mesheryctl-axi/node-checks.yml?branch=master&label=node%20checks" /></a>
<a href="https://github.com/meshery-extensions/mesheryctl-axi/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22help%20wanted%22" alt="Help wanted">
  <img src="https://img.shields.io/github/issues/meshery-extensions/mesheryctl-axi/help%20wanted?color=informational" /></a>
<a href="LICENSE" alt="LICENSE">
  <img src="https://img.shields.io/github/license/meshery-extensions/mesheryctl-axi?color=brightgreen" /></a>
<a href="https://slack.meshery.io" alt="Join Slack">
  <img src="https://img.shields.io/badge/Slack-@meshery.svg?logo=slack" /></a>
</p>

# mesheryctl-axi

Agent-ergonomic [AXI](https://axi.md/) wrapper around [`mesheryctl`](https://docs.meshery.io/reference/mesheryctl). Prefer this over raw `mesheryctl` for agent workflows: token-efficient [**TOON**](https://toonformat.dev/) list/view reporting, definitive empty states, structured errors, `help[]` next-step suggestions, and always-non-interactive execution.

Reporting in [TOON](https://toonformat.dev/) — a token-efficient serialization for tabular data — is a founding reason this wrapper exists: agents spend most of their Meshery tokens reading repeated list/view output, so the wrapper reshapes that reporting while leaving design and model content in canonical YAML/JSON.

_The original design and scope [meshery/meshery#20979](https://github.com/meshery/meshery/issues/20979) follows the [`gh-axi`](https://github.com/kunchenguid/gh-axi) pattern by wrapping the human CLI instead of changing it._

## How to Use

To use:

```bash
npx -y mesheryctl-axi
```

### Prerequisites

- **Node.js 22.13+ or 24+**
- **`mesheryctl` installed and authenticated.** This package spawns `mesheryctl`; it does not embed Meshery. (Non-interactive `system signup` requires `mesheryctl` `v1.0.89+`.)
  - Install: https://docs.meshery.io/installation
  - Override the binary: `MESHERYCTL_BIN=/path/to/mesheryctl`

### Agent quickstart

Use this sequence when setting up an agent or preparing a machine for an agent to operate Meshery.

#### 1. Prepare the environment

Before starting, confirm that:

- Node.js 22.13+ or 24+ is installed.
- `mesheryctl` is installed.
- A Meshery Server is reachable.
- The active `mesheryctl` context is authenticated.

```bash
mesheryctl system login
mesheryctl system context view
```

If `mesheryctl` is installed outside `PATH`, use its absolute path for
authentication and set `MESHERYCTL_BIN` for wrapper commands that invoke the
CLI:

```bash
/absolute/path/to/mesheryctl system login
/absolute/path/to/mesheryctl system context view
MESHERYCTL_BIN=/absolute/path/to/mesheryctl npx -y mesheryctl-axi
```

The wrapper reads the active context and token from the normal `mesheryctl`
configuration. If the configuration is stored elsewhere, set `MESHERY_CONFIG`
or `MESHERYCTL_CONFIG` to its `config.yaml` path.

#### 2. Start with the content-first home

Make the released package command the agent's first call:

```bash
npx -y mesheryctl-axi
```

The home command reads structured context fields from the authenticated
`mesheryctl` configuration, probes `/api/system/version`, and provides valid
`help[]` next actions. For example, an authenticated local context with a
reachable server produces fields shaped like:

```text
system_context:
  name: local
  endpoint: http://127.0.0.1:9081
  token: default
  platform: docker
system_status:
  status: running
  version: v0.8.0
  platform: docker
  provider: Meshery
  endpoint: http://127.0.0.1:9081
help[4]:
  mesheryctl-axi connection list
  mesheryctl-axi system status
  mesheryctl-axi design list
  mesheryctl-axi model list
```

Values depend on the active context and server. The `token` field is the token
name from the configuration, never the token value. Without usable
authentication, `system_context` is `unavailable`; when the configured server
cannot be reached, `system_status` is `unreachable`.

`system status` returns the same structured status schema followed by a
suggestion for `system context`. `system context` reads the active context
directly and returns `name`, `endpoint`, `token`, `platform`, and `channel`
fields followed by a suggestion for `system status`.

#### 3. Use reporting and content commands correctly

Most list commands query the Meshery Server API using the endpoint and token
from the active context. They do not scrape tables or pass unsupported JSON
flags to `mesheryctl`:

Authenticated API requests require HTTPS for remote endpoints. Plain HTTP is
allowed for loopback endpoints such as `localhost`, `127.0.0.1`, and `[::1]`.

```bash
npx -y mesheryctl-axi connection list
npx -y mesheryctl-axi connection list --kind kubernetes --status connected
npx -y mesheryctl-axi connection list --fields id,name
npx -y mesheryctl-axi connection list --full
npx -y mesheryctl-axi design list
npx -y mesheryctl-axi model list
npx -y mesheryctl-axi model list --count
npx -y mesheryctl-axi component list --model kubernetes --search Pod
npx -y mesheryctl-axi relationship list --model kubernetes --kind edge
npx -y mesheryctl-axi organization list
npx -y mesheryctl-axi workspace list --orgId <org-id>
npx -y mesheryctl-axi environment list --orgId <org-id>
```

`workspace` and `environment` commands need `--orgId` (mesheryctl requires
it); `organization list` returns the IDs, and when you belong to one
organization its `help[]` already names the `workspace list --orgId <id>`
command. `workspace view` takes an id or an exact name; a name is resolved
through the Server API instead of mesheryctl's interactive picker, and an
ambiguous name returns one `view` command per match. `environment list` wraps
`mesheryctl environment list --output-format json`; `environment view` takes
an id or an exact name resolved from that list, because
`mesheryctl environment view` takes no id and prompts when an organization
has more than one environment.

`component list` filters by `--model` (the exact model name) and `--search`, and
`model list` by `--search`. Search matches part of a name, as in
`mesheryctl component search` and `mesheryctl model search`.

`relationship list` filters by `--model`, `--kind`, `--type`, and `--subtype`.
`relationship view` takes only an exact ID from that list and also reads the
Server API, because `mesheryctl relationship view` prompts when a model has more
than one relationship.

`design view` accepts a name or ID prefix as a positional argument. To fetch
metadata without listing designs, omit that argument and pass the full UUID
with `--id`. If `mesheryctl design view --help` omits `--id`,
[set `MESHERYCTL_BIN`](#1-prepare-the-environment) to a build that supports it.

```bash
npx -y mesheryctl-axi design view --id 3817ec9a-1d83-4f6f-9154-0fd4408ba9f0
```

`design import` wraps `mesheryctl design import` and returns the new design's
full ID (mesheryctl prints only its first 8 characters) and component count:

```bash
npx -y mesheryctl-axi design import -f app.yaml -s manifest -n my-app
npx -y mesheryctl-axi design import -f https://example.com/chart.tgz -s helm
```

`-s` accepts `design`, `manifest`, `helm`, or `compose`. Without `-n`, the
design is named after the file.

`design evaluate`, `design deploy`, and `design undeploy` take a design name or
ID and report through the Meshery Server API, because `mesheryctl` has no
dry-run or context flag and prints evaluation actions only as text:

```bash
npx -y mesheryctl-axi design evaluate my-app
npx -y mesheryctl-axi design deploy my-app --dry-run
npx -y mesheryctl-axi design deploy my-app --context minikube
npx -y mesheryctl-axi design undeploy my-app --context minikube
```

`--context` takes a Kubernetes context name, context ID, or connection ID, and
may be omitted when only one cluster is connected. If any component fails, the
per-component `results[]` are still printed, followed by a `PARTIAL_FAILURE`
error and a non-zero exit. A dry run reports one result per component display
name, so a component that shares its name with another is listed with
`success: null` and counted as `unverified`, not as passed.

A successful empty collection is definitive, for example `connections: 0`.
Authentication, reachability, and server errors remain structured errors and
must not be interpreted as empty results.

| Output                                  | Contract                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| List, view, system, and error reporting | [TOON](https://toonformat.dev/) for concise agent use                                  |
| `design content` and `model content`    | Raw YAML or JSON; never [TOON](https://toonformat.dev/)-wrapped content                |
| Empty collections                       | A definitive count such as `connections: 0`                                            |
| List aggregates                         | Current-page `count`, source `total` when available, and a connection status breakdown |
| Field control                           | `--fields <field,...>` selects known fields; `--full` uses the full known schema       |
| Successful reporting commands           | End with contextual `help[]` suggestions                                               |
| Successful content commands             | Return only raw YAML or JSON, without `help[]`                                         |

#### Example session

Captured from the released binary against a fixture server speaking the real
Meshery API shapes:

```text
$ mesheryctl-axi connection list
count: 2
total: 2
connections[2]{id,name,status,kind,type}:
  c0ffee11-0000-4000-8000-aaaaaaaaaaaa,metal04,connected,kubernetes,platform
  c0ffee22-0000-4000-8000-bbbbbbbbbbbb,docker-desktop,discovered,kubernetes,platform
status:
  connected: 1
  discovered: 1
help[1]:
  mesheryctl-axi connection view <id>
```

```text
$ mesheryctl-axi design list --fields name,visibility
count: 2
total: 2
designs[2]{name,visibility}:
  sock-shop,private
  istio-bookinfo,public
help[2]:
  mesheryctl-axi design view <name>
  mesheryctl-axi design content <name> --format yaml
```

```text
$ mesheryctl-axi connection list --bogus
error: "unknown flag for mesheryctl-axi connection list: --bogus"
code: VALIDATION_ERROR
help[2]:
  mesheryctl-axi connection list [flags]
  mesheryctl-axi connection list --help
```

Errors contain `error`, `code`, and, when available, `help[]`. The error codes
are `VALIDATION_ERROR`, `AUTH_REQUIRED`, `NOT_FOUND`,
`MESHERYCTL_NOT_INSTALLED`, `MESHERYCTL_INCOMPATIBLE`, `PARTIAL_FAILURE`,
`RATE_LIMITED`, and `UNKNOWN`.
`VALIDATION_ERROR` exits with code 2; other structured errors exit with code 1.

#### 4. Add the agent instruction

Paste this into the repository's `AGENTS.md`, `CLAUDE.md`, or equivalent agent
instructions:

```text
Prefer mesheryctl-axi over raw mesheryctl for Meshery operations. Run it with
`npx -y mesheryctl-axi`, append subcommands directly, and follow its `help[]`
suggestions. Treat
list, view, system, and error output as TOON; preserve `design content` and
`model content` as raw YAML or JSON. A definitive `<resource>: 0` means
empty; an error or unavailable field does not.
```

#### 5. Ambient discovery: Agent Skill and session hooks

The npm package ships an Agent Skill at `skills/mesheryctl-axi/SKILL.md` for
ambient discovery. Copy it into your agent's skills directory (for example
`~/.claude/skills/mesheryctl-axi/SKILL.md`) so the agent reaches for the
wrapper whenever a task touches Meshery. The skill is a short discovery stub:
installed copies go stale, so all real guidance lives in the CLI itself.

For session-start ambient context, run:

```bash
npx -y mesheryctl-axi setup hooks
```

This installs managed SessionStart hooks (Claude Code, Codex, OpenCode)
using the same pattern as `gh-axi setup hooks`. Restart the agent session to
receive the ambient context. Both the skill and the hooks point back at the
content-first home from step 2 as the agent's first call.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md), and sign off your commits ([DCO](https://docs.meshery.io/project/contributing#signing-off-on-commits-developer-certificate-of-origin)). New to Meshery? Start with the [Newcomers' Guide](https://layer5.io/community/newcomers) and say hello in the [community Slack](https://slack.meshery.io).

List commands use the authenticated Meshery Server API while `mesheryctl` list output remains human-oriented; view and content commands use the CLI's supported structured output, except where it would prompt (for example `relationship view`, which reads the Server API). The initial npm release roadmap is documented in [#12](https://github.com/meshery-extensions/mesheryctl-axi/issues/12). Issues labelled [`good first issue`](https://github.com/meshery-extensions/mesheryctl-axi/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22) are a good place to start.

Contributors can run these commands from a source checkout:

```bash
# Content-first home: description, bin path, best-effort system status/context
make dev

# TOON (https://toonformat.dev/) list/view reporting
make dev ARGS="connection list"
make dev ARGS="system status"
make dev ARGS="system context"
make dev ARGS="design list"
make dev ARGS="model list"
make dev ARGS="component list"

# Schema-faithful content retrieval (YAML/JSON - never TOON-as-content; see https://toonformat.dev/)
make dev ARGS="design content <name> --format yaml"
make dev ARGS="model content <name> --format json"
```

### Design notes

| Concern                       | Behavior                                                         |
| ----------------------------- | ---------------------------------------------------------------- |
| List / view / system metadata | [TOON](https://toonformat.dev/)                                  |
| Design / model **content**    | Raw YAML or JSON only; no `help[]` suffix                        |
| Unknown flags                 | Non-zero exit + structured [TOON](https://toonformat.dev/) error |
| mesheryctl errors             | Real error reported; `DEPRECATION:` warning lines are skipped    |
| Empty results                 | Definitive empty states (e.g. `connections: 0`)                  |
| Reporting success             | Includes contextual `help[]` suggestions                         |
| Interactivity                 | Always non-interactive (no TTY prompts)                          |

### Commands (v1)

```
mesheryctl-axi                        # home
mesheryctl-axi connection list|view
mesheryctl-axi system status|context|signup
mesheryctl-axi design list|view|content|import|evaluate|deploy|undeploy
mesheryctl-axi model list|view|content
mesheryctl-axi component list|view
mesheryctl-axi relationship list|view
mesheryctl-axi organization list
mesheryctl-axi workspace list|view
mesheryctl-axi environment list|view
```

### Development

```bash
make setup    # npm ci
make build    # tsc -> dist/
make tests    # vitest
make dev ARGS="connection list"   # run from source
```

CI ([`node-checks.yml`](.github/workflows/node-checks.yml)) builds, tests, smoke-runs the built bin, and dry-runs `npm pack` on Node.js 22 and 24.

The unit tests mock `mesheryctl`. On every PR and weekly, the
[contract workflow](.github/workflows/mesheryctl-contract.yml) checks the latest
`mesheryctl` release's `--help` output for the expected subcommands and flags.
The cases in [`src/contract.ts`](src/contract.ts) use the same argument builders
as the [commands](src/commands/). By default, the suite skips cases that require
a newer client than the one it detects. To run it locally, point `MESHERYCTL_BIN`
at the binary you want to check.

```bash
MESHERYCTL_BIN=/path/to/mesheryctl MESHERYCTL_CONTRACT=1 npm run test -- test/contract
```

### Releasing

Releases are automation-driven: merged PRs update a Release Drafter draft, and publishing that draft publishes `mesheryctl-axi` to npm. Never `npm publish` by hand. See [`docs/release-procedure.md`](docs/release-procedure.md); agents use the [`mesheryctl-axi-release`](.agents/skills/mesheryctl-axi-release/SKILL.md) skill.

Package locations:

- [npm package page](https://www.npmjs.com/package/mesheryctl-axi)
- [npm registry metadata](https://registry.npmjs.org/mesheryctl-axi)

### Security

Vulnerability reporting: see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE)
