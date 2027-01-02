# .github

Defaults GitHub applies to every repository of `abrosimov`, private ones included, that has no file
of the same kind of its own. Repositories do not carry their own copies: one set here keeps the
policy the same everywhere.

What every repository inherits:

- `.github/ISSUE_TEMPLATE/` — the bug report form; blank issues are open to maintainers only, and
  dependency requests are pointed to Renovate's Dependency Dashboard.
- `.github/pull_request_template.md` — the shape of a pull request description.

What cannot be inherited and lives in each repository instead: `LICENSE` (Apache-2.0, from
[repo-template](https://github.com/abrosimov/repo-template)), `CODEOWNERS`, labels, `dependabot.yml`
and the Renovate configuration (the shared preset is
[renovate-config](https://github.com/abrosimov/renovate-config)).

The defaults do not show in a repository's file list or in its clones. Labels a template sets must
exist in every repository that uses it; the bug form sets only `bug`, which GitHub creates in every
new repository.

GitHub reads these defaults only while this repository is public, so nothing private belongs here.

## Go CI standard

Reusable workflows and one composite action that Go repositories call instead of carrying their own
copies of the set-up, cache and gate logic. Each repository keeps its own job graph, its rules file
and its repository-specific jobs; the standard supplies the pieces every Go repository repeats. It
expects `go.mod` at the root of the repository, and sets up Go from it.

| Artefact | Reference | Does |
|---|---|---|
| `go-plan.yml` | `abrosimov/.github/.github/workflows/go-plan.yml@<tag>` | Computes the run's plan: which jobs this change needs |
| `go-task.yml` | `abrosimov/.github/.github/workflows/go-task.yml@<tag>` | Sets up Go and Task, restores (or saves) the cache, runs Taskfile targets |
| `go-gate` | `abrosimov/.github/.github/actions/go-gate@<commit SHA of the tag> # <tag>` | Judges every needed job's result against the plan, inside the caller's `required` job |
| `notify-failure.yml` | `abrosimov/.github/.github/workflows/notify-failure.yml@<tag>` | Records a failed run as an issue |

### Planner interface

The planner is not part of this repository. `go-plan.yml` and `go-gate` run whatever planner the
caller names, either a package of the calling repository (`./cmd/ciplan`) or a pinned module
version (`<module>/cmd/ciplan@<tag>`), through `go run`. They rely on this interface only:

| Call | Reads | Writes | Exit |
|---|---|---|---|
| `check-rules -root <dir> -rules <path>` | the rules file and the work tree under `-root` | findings on standard output, fatal errors on standard error | 0 when the rules are usable and complete; non-zero fails `go-plan.yml` |
| `plan -root <dir> -rules <path> [-since <sha>]` | the rules file, the git history, `GITHUB_EVENT_NAME` and the event payload | one line `plan=<single-line JSON>` appended to `$GITHUB_OUTPUT`, where `jobs.<job id>` is a boolean | 0 when a plan was written; non-zero fails `go-plan.yml` |
| `gate -unmanaged <comma-separated needs>` | the plan from `PLAN`, the needs context as JSON from `NEEDS` | one line per violation | 0 accepts the run; non-zero rejects it |

Which jobs a change selects, what happens when a change cannot be classified, and which results the
gate accepts are decided by the planner and the caller's rules file, not by these workflows. The
reference planner, `cmd/ciplan`, selects every job when it cannot classify a change (fail closed),
and its gate accepts a run only when every unmanaged need succeeded, every job the plan selected
succeeded and every job it did not select was skipped; a need missing from the plan, a plan job
missing from the needs, or a malformed plan rejects the run.

### `go-plan.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `planner` | yes | | The planner's package path (`./cmd/ciplan`) or module version (`<module>/cmd/ciplan@<tag>`) as given to `go run`; no program arguments |
| `planner-ref` | no | empty | Ref of the calling repository whose planner judges the change; empty or the all-zero SHA (a branch's first push) runs the planner from the head checkout, the latter with a warning; a ref that does not exist fails the job |
| `rules` | no | `.github/ciplan.json` | Path of the rules file |
| `since-workflow` | no | empty | Workflow file name; on `schedule`, the head SHA of its last successful run on the default branch is passed to the planner as `-since` |
| `runs-on` | no | `ubuntu-latest` | Runner label |

| Output | Meaning |
|---|---|
| `plan` | The plan as single-line JSON; `fromJSON(needs.plan.outputs.plan).jobs.<job>` is a boolean |

Checks out the full history, sets up Go, runs the planner's `check-rules` and then `plan`. The job
fails when either exits non-zero, which the gate then reports. The `-since` lookup runs in a
separate job, only on `schedule` with `since-workflow` set; when it finds no successful run or the
API call fails, the planner runs without `-since`. Permissions: the lookup job requests
`actions: read` and the planning job `contents: read`. GitHub checks the permissions a called job
requests before it evaluates the job's `if:`
([actions/runner#4151](https://github.com/actions/runner/issues/4151)), so every calling job grants
both `contents: read` and `actions: read`, whether or not it sets `since-workflow`; otherwise the
run fails to start with "The nested job 'since' is requesting 'actions: read'".

A repository that hosts its own planner sets `planner-ref` (for example the pull request's base), so
the code under change does not select its own jobs. This covers selection only: `go-gate` runs
`gate` from the caller's checkout, so a repository that hosts its own gate runs `gate` from a base
checkout in its `required` job instead of using `go-gate`. The workflow checks the ref out into
`.planner` with a read-only token and runs `check-rules` and `plan` from there, with `-root` at the
head checkout: the rules file and the history being judged still come from the head. When the ref
does not contain the planner's package path (the planner is being added), it falls back to the
head's planner and emits a warning. `planner-ref` applies only to a package path of the calling
repository (`./cmd/ciplan`); with a module version it is ignored with a warning.

Because the ref's planner reads the head's rules file, a change that adds a field to the rules
format and uses it in the same pull request is rejected: the reference planner decodes the rules
strictly, so `check-rules` fails and with it the `plan` job. Such a change lands in two pull
requests, the planner first and the rules that use the new field second.

### `go-task.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `tasks` | yes | | Newline-separated Taskfile invocations, run in order; each line is split on whitespace into the arguments of one `task` call (`lint`, `test:gate RACE=1`), and quotes are not interpreted |
| `task-version` | yes | | Task release, literal and without a leading `v` (`3.49.1`) |
| `runs-on` | no | `ubuntu-latest` | Runner label |
| `cache` | no | `restore` | `restore`: restore only; `save`, for cache-warming jobs only: on an exact-key hit skip the tasks, on a miss restore by prefix, run the tasks and save when they succeed; `none`: no cache |
| `cache-files` | no | `go.sum`, `pins.env`, `Taskfile.yml`, `.golangci.yaml` (one per line) | Newline-separated globs of tracked files whose content forms the cache key |
| `cache-prefix` | no | `hermetic` | First segment of the cache key |
| `fetch-depth` | no | `1` | Commits to fetch; `0` fetches the full history |
| `timeout-minutes` | no | `15` | Job timeout |
| `env` | no | empty | Newline-separated `KEY=value` lines written to the job environment; keys must match `^[A-Z_][A-Z0-9_]*$` |

| Output | Meaning |
|---|---|
| `key` | The exact cache key; empty when `cache` is `none` |

Checks out the repository without persisting credentials and sets up Go without setup-go's own
cache. It installs Task in up to three runs of the `go-task/setup-task` action, each of which
retries its own download; these are the only retried steps, and the targets never are. Then it runs
the targets. Permissions: `contents: read`. The workflow takes no secrets.

The cache holds the directory `.hermetic`, where the repository's tools, Go module cache and build
cache live. Its key format is part of this contract, so a caller that restores the same cache
inline can rely on it:

```text
<cache-prefix>-<RUNNER_OS>-<RUNNER_ARCH>-go<Go version>-<hash>
```

`<Go version>` is the version setup-go installs from `go.mod`, and `<hash>` is the hexadecimal
sha256 of the output of `git ls-files --stage -- ':(glob)<glob>' …` over the `cache-files` globs,
so it changes exactly when the content of those tracked files does. A restore that misses the exact
key takes the newest entry with the prefix up to `go<Go version>-`, so a dependency bump pays only
for its difference.

With `save`, the job first looks the exact key up without downloading. On a hit it ends
successfully with the notice "cache already present" and runs no tasks; on a miss it restores by
prefix, runs the tasks and saves when they succeed. A saver therefore costs little when nothing
changed and rebuilds the entry after a failed save or an eviction. `save` is for cache-warming jobs
only: because a hit skips the tasks, a job whose tasks are a check (tests, lint) uses `restore`,
and a separate warming job saves. Use `save` only in runs on the default branch or on a schedule: a
cache saved by a pull-request run is visible to that pull request alone.

### `go-gate`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `planner` | yes | | The planner's package path or module version, as for `go-plan.yml`; no program arguments |
| `plan` | yes | | `${{ needs.plan.outputs.plan }}` |
| `needs` | yes | | `${{ toJSON(needs) }}` |
| `unmanaged` | no | `plan` | Comma-separated needs the plan does not list; each must have succeeded |

No outputs. Two steps: set up Go, then run the planner's `gate` with `PLAN` and `NEEDS` in the
environment; a non-zero exit fails the calling job. The calling job must check out the repository
first.

The steady-state reference is the full commit SHA of a release tag, with the tag as a comment
(`uses: abrosimov/.github/.github/actions/go-gate@<40-character SHA> # v0.1.0`). A repository whose
Actions settings require SHA pinning rejects an action referenced by tag; only reusable workflows
may still be referenced by tag there. Until a caller can pin a released SHA, it may copy the two
steps into its `required` job instead. The trade-off: the copy needs no release of this repository,
but it duplicates the gate steps, and Renovate then updates only the actions pinned inside the copy,
not the copied steps themselves. The first repository to call the composite does so after the first
release tag exists.

### `notify-failure.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `title` | yes | | Issue title; one open issue exists per title |
| `label` | no | `ci-failure` | Label the issue carries; created when missing |

No outputs. Opens an issue with a link to the failed run, or comments on the open issue with the
same title and label. It never closes an issue: close it by hand once the cause is fixed.
Permissions: `issues: write`, in this job only.

### The `required` job belongs to the caller

The required status check is `required`, and the job that produces it must be defined in the
calling workflow, never inside a called workflow: a job of a called workflow is not guaranteed to
report its check under its own job name, and GitHub reports a skipped required check as passing.
The caller's `required` job therefore runs with `if: always()`, needs every other job of the
workflow, checks out the repository and runs `go-gate` (or its two steps).

### A caller in outline

A pull-request and default-branch workflow has a `plan` job that calls `go-plan.yml` with the
repository's planner. Each job that only sets up and runs Taskfile targets calls `go-task.yml`,
needs `plan`, and carries `if: fromJSON(needs.plan.outputs.plan).jobs.<job id>`; the job ids equal
the names in the rules file. Jobs specific to one repository (a release check, review comments)
stay inline under the same `if`.

One cache saver job calls `go-task.yml` with `cache: save` and the targets that install every tool
and fill the build cache, so pull-request jobs restore a complete cache and never write one. It may
run on every push to the default branch: when the exact key already exists it ends after the lookup
without running the targets.

The `required` job closes the workflow as described above. Concurrency stays in the caller. Pull
requests group by ref and cancel superseded runs. Default-branch runs use one group per commit, for
example `group: ci-${{ github.ref == 'refs/heads/<default>' && github.sha || github.ref }}`,
because in a group per ref GitHub replaces a pending run and the replaced commit gets no verdict.

A scheduled workflow calls `go-plan.yml` with `since-workflow` set to its own file name, so its
jobs run only when the default branch moved since its last successful run, and ends with a job that
needs every other job, runs on `if: failure()` and calls `notify-failure.yml`. The vulnerability
scan runs daily and unconditionally in a workflow of its own, outside this gated one: a scan that
fails on a new advisory would otherwise keep the gated workflow red and its last successful commit
stale.

The calling job grants each called workflow the permissions listed above (`contents: read` and
`actions: read` for `go-plan.yml`, `contents: read` for `go-task.yml`, `issues: write` for
`notify-failure.yml`): a called workflow can only narrow what its caller grants.

### Versions

Releases are tags `vX.Y.Z` on merge commits of `master`, starting at `v0.1.0`. Consumers reference
the reusable workflows by tag, and Renovate pins the tag's commit digest beside it; they reference
`go-gate` by that commit SHA with the tag as a comment, which Renovate keeps up to date. Every
third-party action inside the standard is pinned to a full commit SHA. A bump of the reference
edits a workflow file in the consumer, which its planner treats as a change that selects every job.

## Rust and Python task workflows

`rust-task.yml` and `python-task.yml` are the counterparts of `go-task.yml` for Rust and Python
repositories: each sets up its language and Task, restores (or saves) the `.hermetic` cache and runs
Taskfile targets. Every input, the output `key`, the `save` and `restore` modes, the three attempts at
setting up Task, the permissions (`contents: read`) and the absence of secrets are as described for
`go-task.yml` above; only what differs is listed here. They are referenced the same way:
`abrosimov/.github/.github/workflows/rust-task.yml@<tag>`.

### `rust-task.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `toolchain-file` | no | `rust-toolchain.toml` | The `rust-toolchain.toml` whose `channel` the job uses; the Cargo workspace is the `Cargo.toml` beside it |
| `cache-files` | no | `**/Cargo.lock`, `**/rust-toolchain.toml`, `Taskfile.yml` (one per line) | As for `go-task.yml` |
| `env` | no | empty | As for `go-task.yml`; written after the Rust layout, so a line overrides it |

The workflow sets the Rust layout itself, because Cargo and rustup read it from the environment:
`RUSTUP_HOME`, `CARGO_HOME` and `CARGO_TARGET_DIR` point to `rustup`, `cargo` and `target` under
`.hermetic/stacks/rust/`, and `CARGO_INCREMENTAL=0`. rustup on the runner installs the channel of
the toolchain file on first use, into that `RUSTUP_HOME`, so the toolchain is cached with the rest.
The caller's Taskfile must not set these variables to other paths, or the cache holds nothing it
uses. The cache key is

```text
<cache-prefix>-<RUNNER_OS>-<RUNNER_ARCH>-rust<channel>-<hash>
```

with `<hash>` as for `go-task.yml`. Before it saves, a `save` job removes the artefacts of the
workspace's own packages from every profile of the target directory (their `.fingerprint`, `build`
and `deps` entries and binaries), because each commit rebuilds them; the dependencies remain.

### `python-task.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `python-version-file` | no | `.python-version` | The file whose first line that is neither blank nor a comment is the Python version; the cache key names it |
| `uv-version` | no | empty | uv release, literal and without a leading `v`; empty lets `astral-sh/setup-uv` read `required-version` from `uv.toml` or `pyproject.toml`, or take the latest release |
| `cache-files` | no | `uv.lock`, `pyproject.toml`, `.python-version`, `Taskfile.yml` (one per line) | As for `go-task.yml` |

It installs uv without setup-uv's own cache. Python and the project environment come from the
caller's Taskfile, which puts uv's cache, the managed Python and the environment under `.hermetic/`
(`UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `UV_PROJECT_ENVIRONMENT`), as the Go Taskfiles do for Go;
what the Taskfile puts elsewhere is not cached. The cache key is

```text
<cache-prefix>-<RUNNER_OS>-<RUNNER_ARCH>-py<Python version>-<hash>
```

## CI trace

`ci-trace.yml` records the calling run as an OpenTelemetry trace, one span per job and step, with
[dash0hq/otel-cicd-action](https://github.com/dash0hq/otel-cicd-action). The action does not send
to the gateway itself: the workflow starts an
[otelcol-otelbox](https://github.com/abrosimov/otelcol-otelbox) relay on the runner, the action
sends to it over loopback, and the relay forwards to the public OTLP gateway with the CI client
certificate (mTLS) and the ingest bearer token. The gateway therefore sees one CI client, whatever
the repository or job.

It is opt-in per repository and off by default. A repository that has not opted in, or whose run
has no access to the secrets, sees no change and no failure.

### Opting a repository in

1. Add the job below to the workflow to record, as its last job.
2. Create the repository secrets `CI_TRACE_CLIENT_CERT`, `CI_TRACE_CLIENT_KEY` and
   `CI_TRACE_INGEST_TOKEN` (table below). The certificate must be on the gateway's client roster
   and the token in its ingest token list.
3. Set the repository variable `CI_TRACE_ENABLED` to `true`. GitHub expressions compare strings
   ignoring case, so `TRUE` or `True` also turn it on. Deleting the variable, or any other value,
   turns the recording off again without a change to the workflow.

```yaml
  ci-trace:
    name: CI trace
    # Every other job of the workflow, so the trace covers the whole run.
    needs: [build, test, required]
    if: ${{ always() }}
    permissions:
      actions: read
    uses: abrosimov/.github/.github/workflows/ci-trace.yml@<commit SHA of the tag> # <tag>
    with:
      enabled: ${{ vars.CI_TRACE_ENABLED == 'true' }}
    secrets:
      CI_TRACE_CLIENT_CERT: ${{ secrets.CI_TRACE_CLIENT_CERT }}
      CI_TRACE_CLIENT_KEY: ${{ secrets.CI_TRACE_CLIENT_KEY }}
      CI_TRACE_INGEST_TOKEN: ${{ secrets.CI_TRACE_INGEST_TOKEN }}
```

Keep the job out of the `needs` of the `required` job: the trace is observational and is not a
check. The calling job grants `actions: read` even while the recording is off: GitHub checks the
permissions a called job requests before the job runs, and a caller that grants less fails the
whole run at start.

### `ci-trace.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `enabled` | no | `false` | Record the run; callers pass `${{ vars.CI_TRACE_ENABLED == 'true' }}` |
| `service-name` | no | empty | `service.name` of the trace; empty uses the calling repository's name |
| `gateway-endpoint` | no | `otel.abrosimov.tech:443` | `host:port` of the gateway's public OTLP/gRPC ingress |
| `relay-version` | no | `2.9.0` | otelcol-otelbox release run as the relay, without a leading `v` |
| `relay-sha256` | no | the digest of 2.9.0 | SHA-256 of that release's `otelcol-otelbox_linux_amd64`; changes together with `relay-version` |

| Secret | Meaning |
|---|---|
| `CI_TRACE_CLIENT_CERT` | PEM client certificate on the gateway's mTLS roster |
| `CI_TRACE_CLIENT_KEY` | PEM private key of that certificate |
| `CI_TRACE_INGEST_TOKEN` | The gateway's ingest bearer token for CI, without the `Bearer ` prefix |

| Repository variable (read by the caller) | Meaning |
|---|---|
| `CI_TRACE_ENABLED` | `true`, in any letter case, turns the recording on; unset or any other value leaves it off |

No outputs. Permissions: `actions: read`, to read the run, its jobs and steps; the job requests
nothing else. The action also looks up job annotations and pull-request labels; in a private
repository those lookups lack permission, are logged as info, and the trace carries neither. It
runs on `ubuntu-latest`, because the relay release ships for linux/amd64 only.

What the job does in each state; only the last two rows fail it:

| State | Result |
|---|---|
| `enabled` is false | Notice "off for this repository"; nothing else runs; succeeds |
| Enabled, a secret absent (a fork's pull request, a Dependabot run, a repository without the secrets) | Notice "not configured" naming the absent secrets; succeeds |
| `gateway-endpoint` is not `host:port`, a secret is malformed, or the relay cannot be downloaded or started | Warning naming the cause; succeeds |
| The trace action fails (GitHub API, export) | Its step shows the failure, the job continues and succeeds |
| The gateway refuses the spans, or they are not delivered within 60 seconds | Warning with the relay's last warnings and errors; succeeds |
| Enabled with every secret present, and `relay-version` or `relay-sha256` is malformed | Fails, naming the input |
| The release's published digest differs from `relay-sha256`, the download does not match it, or the binary reports a version other than `relay-version` | Fails, naming both values: the pin is wrong, not the telemetry |

The relay listens on `127.0.0.1` only, with an in-memory queue, because the runner is discarded
after the job. It stamps every span with `otelbox.client.name` (`github-actions`),
`otelbox.client.repository` and `otelbox.client.certificate.sha256`, the fingerprint by which the
gateway's roster names the certificate, so a recorded run is attributable without trusting a token
name. The certificate, key and token are written to owner-only files under the runner's temporary
directory, are never printed, and are deleted when the job ends. Before the job ends it waits up to
60 seconds for the relay to deliver what it accepted, then stops the relay.

The action reads the run through the API while this job is still running, so the trace job's own
span is incomplete. The commit message and the author and committer names and addresses of the head
commit are exported as span attributes; the action has no switch to leave them out.

Callers reference the workflow by the full commit SHA of a release tag, with the tag as a comment;
Renovate keeps both up to date. The trace action inside is pinned to a full commit SHA. A new relay
release is adopted by changing `relay-version` and `relay-sha256` together, here or in a caller.

## Task

The `setup-task` composite action installs the one [Task](https://taskfile.dev) release every
repository's CI runs. The fleet CI policy expects each `run:` step to be a single `task` call, and
every job with such a step to use this action before its first one:

```yaml
    steps:
      - uses: actions/checkout@<full commit SHA> # v7
      - uses: abrosimov/.github/.github/actions/setup-task@<full commit SHA>
      - run: task test
```

It has no inputs and no outputs. It reads Task's release through the API with the job's token and
needs no permission beyond what the job already has. The Task release is set in the action itself,
so a caller moves to a new release by pinning the commit of this repository that sets it.

## Tamias

`abrosimov/.github/.github/actions/setup-tamias@<full commit SHA>` installs Task and the Tamias
binary on Linux x64 and arm64 runners with Docker Buildx. The calling job grants `packages: read`,
and its repository has read access to the Tamias package in GHCR. A job that calls
`tamias secret get` also grants `id-token: write`.

The action exports `/tamias` from the image pinned in [its Dockerfile](.github/actions/setup-tamias/Dockerfile).
Renovate tracks the image tag and digest there. A caller adopts a new pin by updating the action's
commit SHA.

## Secret scan

`gitleaks.yml` runs [gitleaks](https://github.com/gitleaks/gitleaks) over the commits a change adds
and fails when it finds a secret. Every repository with Actions on calls it from its gated workflow
and lists the calling job in the needs of its `required` job, so a leaked secret blocks the merge.

```yaml
  gitleaks:
    name: gitleaks
    permissions:
      contents: read
    uses: abrosimov/.github/.github/workflows/gitleaks.yml@<full commit SHA>
```

| Input | Required | Default | Meaning |
|---|---|---|---|
| `version` | no | `8.30.1` | gitleaks release, without a leading `v` |
| `sha256` | no | the digest of 8.30.1 | SHA-256 of that release's `gitleaks_<version>_linux_x64.tar.gz`; changes together with `version` |
| `runs-on` | no | `ubuntu-latest` | Runner label; the release asset is for linux/amd64 |

No outputs, no secrets. Permissions: `contents: read`.

What it scans, by the event that started the caller:

| Event | Commits scanned |
|---|---|
| `pull_request` | those on the head and not on the base branch: `origin/<base>..<head>` |
| `push` | those the push added: `<before>..<after>`; a push with no previous commit scans its head commit alone, with a warning |
| any other | the checked-out commit alone |

Secrets already in a repository's history are not this workflow's business: a full scan of the
history is run by hand. Findings are redacted in the log. A false positive is silenced in the
calling repository with a `.gitleaksignore` (one finding fingerprint per line, as gitleaks prints
it) or a `.gitleaks.toml` at its root, both read by gitleaks itself.

## Proto release

Two reusable workflows release a proto repository whose default branch holds `.proto` sources and
no generated code: `release-proto-go.yml` tags a commit outside the default branch that adds the
generated Go module, and `release-python.yml` builds the generated Python package. What is
generated, and how, stays in the calling repository's Taskfile; the workflows run the Taskfile
invocations they are given and do the steps every such repository repeats. The caller computes the
version and decides whether there is a release at all.

```yaml
  go:
    needs: version
    permissions:
      contents: write
    uses: abrosimov/.github/.github/workflows/release-proto-go.yml@<full commit SHA>
    with:
      version: ${{ needs.version.outputs.version }}
      go-version-file: tools/<tool>/go.mod
      assemble: release:go:assemble

  python:
    needs: version
    permissions:
      contents: read
    uses: abrosimov/.github/.github/workflows/release-python.yml@<full commit SHA>
    with:
      version: ${{ needs.version.outputs.version }}
      working-directory: python
      generate: python:generate

  publish:
    needs: [go, python]
    runs-on: ubuntu-latest
    environment: pypi
    permissions:
      id-token: write
    steps:
      - uses: actions/download-artifact@<full commit SHA>
        with:
          name: ${{ needs.python.outputs.artifact-name }}
          path: dist
      - uses: pypa/gh-action-pypi-publish@<full commit SHA>
```

The job that publishes to PyPI belongs to the caller: PyPI trusted publishing does not accept a
token minted inside a reusable workflow
([PyPI's troubleshooting](https://docs.pypi.org/trusted-publishers/troubleshooting/)), so
`release-python.yml` stops at the artefact.

### `release-proto-go.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `version` | yes | | The tag, `vX.Y.Z` |
| `go-version-file` | yes | | `go.mod` (or `go.work`) whose Go the assembly and the verification use |
| `assemble` | yes | | Newline-separated Taskfile invocations, run at the repository root, that write the module tree into the directory named by `MODULE_DIR`; `RELEASE_VERSION` holds the version as given, `vX.Y.Z`. Split as in `go-task.yml` |
| `ref` | no | the caller's `github.sha` | Full SHA of the commit released |
| `runs-on` | no | `ubuntu-latest` | Runner label |
| `timeout-minutes` | no | `15` | Timeout of each job |

| Output | Meaning |
|---|---|
| `commit` | SHA of the release commit the tag points at |

Two jobs. `assemble` (`contents: read`) checks out `ref`, sets up Go without a cache and Task, runs
the invocations, and fails unless `MODULE_DIR` then holds a `go.mod`. It runs `go mod tidy` in the
module and packs it as one tar file. It then builds the tree the release commit will have, the
tree of `ref` with the module added at the root, the same way `tag` builds it, writes it as a tree
object and extracts it with `git archive`, which applies `export-ignore` as the go command does
when it zips the tagged module. At the root of that tree it requires `go.mod` to declare `github.com/<owner>/<repository>`, with `/vN` appended
from major version 2 on, as the Go module proxy requires, and runs `go build ./...` and
`go vet ./...`. A directory of the tree that is not part of the module must therefore build too, or
carry a name the go command skips (a leading `_` or `.`, or `testdata`). It uploads the tar file,
kept for 7 days.

`tag` (`contents: write`, the only write scope) downloads it and writes the release commit: the
tree of `ref` with the module added at the root, files the repository's `.gitignore` excludes
included, with `ref` as its one parent, authored and committed by `github-actions[bot]`, and dated
with the committer date of `ref`. The same inputs therefore always give the same commit. It pushes
that commit as the lightweight tag `version` and pushes nothing else, so the tag is the only ref
that reaches the commit. The token is passed to `git push` as a header and never persisted in the
checkout. A re-run of the same release pushes the same object, which the existing tag already
holds, and succeeds; a tag holding a different commit makes the push fail.

The calling workflow recomputes the version on a retry, so a retry only works while the commit
released is still the head it releases from. For a later retry the caller gives its own dispatch
input that names the tag and calls only `release-python.yml` with `ref` set to the tag's parent;
the tar file's 7 days cover re-running a failed `tag` job of the same run.

GitHub checks the permissions a called job requests before it evaluates its `if:`
([actions/runner#4151](https://github.com/actions/runner/issues/4151)), so every calling job grants
`contents: write`. A dry run in a pull request therefore runs the caller's Taskfile targets in a job
of its own instead of calling this workflow.

### `release-python.yml`

| Input | Required | Default | Meaning |
|---|---|---|---|
| `version` | yes | | `X.Y.Z`; a leading `v` is removed |
| `working-directory` | yes | | Directory of the package's `pyproject.toml`, relative to the repository root |
| `ref` | no | the caller's `github.sha` | Full SHA of the commit to build |
| `generate` | no | empty | Newline-separated Taskfile invocations run at the repository root before the build, with `RELEASE_VERSION` set to the version without the `v`, `X.Y.Z`; empty runs none and installs no Task |
| `go-version-file` | no | empty | `go.mod` (or `go.work`) whose Go the generation needs; empty sets up no Go |
| `import-check` | no | empty | Newline-separated modules imported from the installed wheel |
| `artifact-name` | no | `python-dist` | Name of the uploaded artefact |
| `runs-on` | no | `ubuntu-latest` | Runner label |
| `timeout-minutes` | no | `15` | Job timeout |

| Output | Meaning |
|---|---|
| `artifact-name` | Name of the artefact; the wheel and the sdist are at its root |

One job, `contents: read`, no cache. It checks out `ref`, sets up uv (and Go and Task
when asked), runs the invocations, writes `version` into the checkout's `pyproject.toml` with
`uv version --frozen`, so the package declares a static placeholder version, and runs `uv build`.
It fails unless the build wrote exactly one wheel and one sdist. With `import-check`, it installs
the wheel into a fresh virtual environment and imports each module there. It uploads the two files
by exact path, kept for 7 days, so a re-run of a failed publish job still finds them. After that,
the caller builds the release again from `ref`, which gives a package with the same contents. The workflow takes no
secrets and publishes nothing.
