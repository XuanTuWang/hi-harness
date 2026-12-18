# Evaluating hi harness Through Public Interfaces

`evals/` is a standalone, black-box evaluation runner for hi harness. It tests both **isolated policy stages** (event routing, event delivery, memory recall, notification eligibility) and **end-to-end user tasks** (explicit Goal creation, Main agent autonomous Goal creation) without modifying product code or reading internal database tables.

Four design rules guide the runner:

1. **Public interfaces only**: Every adapter drives hi harness through `@hi-harness/client-sdk` or public package exports—no product hooks, private SQLite table queries, or eval-only prompts.
2. **No label leakage**: Before execution starts, every run is split into an **execution plan** (inputs + environment) and a **grading plan** (ground-truth labels). Workers only ever see the execution plan.
3. **Verifiable offline replay**: Every run writes a SHA-256 sealed archive (`evidence/` + `traces/`). You can re-score results or inspect step-by-step traces offline without starting hi harness or spending model tokens again.
4. **Honest accounting for missing data**: Incomplete observations, timeouts, or degraded pipelines (such as an unavailable reranker) stay `unknown`; skipped cases stay `not_executed`; missing token or call counts stay `null`.

For a worked example of diagnosing a failed delivery from traces, see [TRAJECTORIES.md](TRAJECTORIES.md).

## Run a selection

From a checkout with locked dependencies installed, build the workspace once. The `offline` suite starts disposable local services with synthetic data and needs no model credentials.

```sh
pnpm typecheck
node scripts/build/copy-assets.mjs

# Inspect available cases
node evals/run.mjs suite --list
node evals/run.mjs suite --list --suite memory --stage memory-recall

# Run the offline suite, re-score offline, and inspect traces
scratch=$(mktemp -d)
node evals/run.mjs suite --suite offline --parallel 2 --out "$scratch/run"
node evals/run.mjs score --out "$scratch/run"
node evals/run.mjs trace --out "$scratch/run" --case events.delivery --sample payments --channel agent

# Typecheck and test the eval platform itself
pnpm eval:check
pnpm eval:test
```

Selection and exit behavior:

- Filter with repeatable `--case`, `--suite`, `--scope`, `--stage`, or `--tag`. Repeated values for the same flag form a union; different flags intersect.
- Filtering by `--stage` selects whole cases so related checks keep their full denominators.
- Unknown filter names and empty selections fail before execution starts.
- Use `--repeat <n>` for independent rounds. Every run requires a fresh `--out` directory.
- `suite` exits non-zero if any trial did not pass or a trace journal hit a collection error (check `report.json` for partial results). `score` verifies the archive and prints the report regardless of business outcomes.

## Architecture

### Where `evals/` sits in hi harness

`evals/` is a peer consumer of hi harness's public interfaces alongside the Desktop app and the `hh` CLI:

```text
Gateway HTTP/WS + Public Package Exports
        │
        ▼
@hi-harness/client-sdk (shared public contract)
   ├── apps/desktop
   ├── hh CLI (thin wrapper for humans and external scripts)
   └── evals/ (calls SDK directly for E2E, public package exports for stage checks)
```

- **End-to-end and Gateway cases** talk to a disposable hi harness Runtime Service through `@hi-harness/client-sdk`, preserving request-level HTTP timing and `AbortSignal` cancellation.
- **Stage-only policy cases** call public package exports directly so they run fast and offline without booting a full Gateway.

### Execution and scoring flow

```mermaid
flowchart LR
  Cases["1. Cases and datasets (cases/ + datasets/)"] --> Plan["2. Discover and split (core/catalog.mjs)"]
  Plan -->|"inputs and env only"| Exec["execution.json"]
  Plan -->|"labels and grader refs"| Grade["grading.json"]

  Exec --> Workers["3. Isolated workers (scheduler + child process)"]
  Workers -->|"public SDK or exports"| Product["hi harness Runtime or package"]
  Product -->|"observations and receipts"| Archive["4. Sealed archive (evidence/ + traces/ + seal.json)"]

  Archive --> Scorer["5. Offline score and trace (score / trace)"]
  Grade --> Scorer
  Scorer --> Report["6. report.json (TP/FP/TN/FN, latency, tokens)"]
```

Every run records two trace channels per attempt (`engineering` and `agent`; see [TRAJECTORIES.md](TRAJECTORIES.md#two-channels-per-attempt)). Inspect them offline with `trace --channel engineering`, `--channel agent`, or omit `--channel` to interleave both in order. Filter by `--trial`, `--case`, or `--sample`. `trace` never calls hi harness.

### Module responsibilities

| Directory       | Role                                                                                        | Key boundary                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `cases/`        | Case definitions (`case.json`, `environment.json`, `inputs.jsonl`, `labels.jsonl`)          | Copy a folder and assign a new ID to add a case—no central registry edit required.               |
| `datasets/`     | Versioned inputs and labels shared across multiple cases (e.g. `notes-v1`)                  | Bump `revision` when dataset contracts change.                                                   |
| `environments/` | Provisions disposable local SQLite/Runtime instances or opt-in live endpoints               | Cleans up in `finally`; credentials stay in worker env vars and never enter frozen plans.        |
| `adapters/`     | Drives hi harness through public SDKs or exports and returns structured observations        | No product hooks, private table reads, eval prompts, or access to ground-truth labels.           |
| `graders/`      | Pure functions turning `(observation, check, params)` into `true`/`false`/`null` + evidence | Pure and offline; no network or side effects.                                                    |
| `trajectories/` | Dual-channel JSONL journal (`engineering` + `agent`) and offline reader                     | Strict scalar allowlist strips raw prompts, tool arguments, response bodies, headers, and paths. |
| `core/`         | Discovery, bounded scheduling, worker timeouts, SHA-256 sealing, and metrics                | Contains no hi harness product logic.                                                            |

### Replay integrity and security boundary

- **Offline scoring**: Runs in a separate process after all workers exit, verifying the frozen plans, content-addressed evidence, and recorded JS source hashes across `core/`, `trajectories/`, `graders/`, `adapters/`, and `environments/`. Archive data is never executed as code.
- **What hashes cover**: Source hashes cover eval JavaScript only—not built workspace packages, external services, or models. The manifest also records the Git commit and dirty state when available (`null` in an exported tree). Check out the matching revision to replay older scoring versions.
- **Isolation boundary**: Each worker runs in its own forked child process with a fresh temporary `HOME` and `TMPDIR`. This is **not** an OS sandbox. Run live agent cases only with a disposable isolated profile that cannot access the repo checkout, unrelated credentials, or the output archive.

## Lifecycle, cancellation, and diagnosis

- **Timeouts**: Workers get 30s for setup and `observeUntilMs + 3s` for execution. On timeout or cancellation, the parent requests an abort, allows 3s to enter cleanup, and gives cleanup its own 10s budget. The first stop reason stays on the trial while engineering events record any forced shutdown. Forced termination targets the worker process group on POSIX and the process tree on Windows (processes that deliberately detach may escape).
- **Redacted diagnostics**: Trial diagnostics and engineering events record the failing phase, local source file and line, error class, recognized error code, HTTP status, and known failure hint when available. Raw error messages and stack traces are excluded to avoid leaking credentials. Optional Main usage and Run detail failures appear as explicit trace gaps.
- **Repo integration**: The root workspace check enforces public package imports inside `evals/`. Both `pnpm check` and `pnpm check:full` run TypeScript with `checkJs` across the runner, adapters, environments, graders, and trace modules, and both daily and full test runs include `evals/tests/`.

## What each path measures

| Case                      | Boundary                                                                                                   | Interpretation                                                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goals.board`             | End-to-end public Goal creation and list readback on a fresh hi harness Runtime                            | Measures the explicit user action up to the Goal board API.                                                                                                    |
| `goals.main`              | End-to-end Main message, matching human-triggered Run, and Goal readback                                   | Measures autonomous creation. Never pre-creates the requested Goal.                                                                                            |
| `events.judge`            | Event Decision service with a configured provider                                                          | Measures `do`, `wait`, and `record` separately per candidate. Prompts adapt synthetic examples from [#263](https://github.com/hi-harness/hi-harness/pull/263). |
| `events.delivery`         | Real event ingestion, inbox, and delivery with fixed upstream actions, immediate flush, and local receiver | Measures selection and receipt independently. A receiver receipt stops at acceptance.                                                                          |
| `notifications.attention` | Public attention projection with frozen conversation snapshots                                             | Tests banner eligibility at the time boundary. OS delivery and user reads remain unobserved.                                                                   |
| `memory.create`           | Explicit document write followed by public readback                                                        | Tests persistence. Automatic extraction requires a separate case.                                                                                              |
| `memory.keyword`          | Public memory service using a fixed corpus and keyword-only retrieval                                      | Measures top-1 against the labeled corpus, including a no-answer query.                                                                                        |
| `memory.recall`           | Public Memory SDK on an isolated Gateway with the same corpus and labels                                   | Includes the full product recall pipeline. Partial results (such as an unavailable reranker) stay `unknown`.                                                   |

Opt-in live cases:

- `events.judge`: set `HH_EVAL_JEV_URL` to a trusted JEV endpoint or supply `HH_EVAL_DECISION_CONFIG` as described below.
- `goals.main`: set `HH_EVAL_RUNTIME_CONFIG` to a dedicated hi harness runtime profile file and `HH_EVAL_PROFILE` to the profile ID.

Missing configuration records `not_executed`. Running `suite` with no filters selects all cases, including live ones. Integration tests use HTTP fixtures for Main and JEV and exercise the real local Runtime for the offline Goal board.

### Compare decision providers

Set `HH_EVAL_DECISION_CONFIG` to the absolute path of a private JSON file outside the checkout (mode `0600`). It takes precedence over `HH_EVAL_JEV_URL`. Use a separate provider configuration for each run, for example `{"provider":"gemini-decisions","token":"<dedicated key>"}`, `{"provider":"openai-decisions","token":"<dedicated key>"}` or `{"provider":"jev","endpoint":"<trusted URL>"}`. The runner records a digest of the file. Keep keys out of commands and reports.

```sh
export HH_EVAL_DECISION_CONFIG=/absolute/path/to/provider.json
node evals/run.mjs suite --case events.judge --out "$(mktemp -d)/run"
node packages/memory/evals/decision-admission.mjs
```

Both commands send synthetic data to the configured service and may incur charges. Compare per-action metrics and elapsed time in the event report. The admission probe sends four fictional events in one batch and prints correct decisions, elapsed time and reported tokens (`null` when unavailable). These small probes check integration. Use representative samples and the provider's actual billing data before drawing conclusions about quality or cost.

## Add a case

Copy [events/delivery](cases/events/delivery) under `cases/` and assign a new ID. No registry edit is needed when reusing existing builders, adapters, and graders.

| File               | Responsibility                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `case.json`        | Stable `id`, `revision`, `suites`, optional `tags`, `scope` (`stage` or `e2e`), `adapter`, `environment`, `dataset`, `grader`, and `window`.       |
| `environment.json` | Builder name and initial state or explicitly replaced dependencies.                                                                                |
| `inputs.jsonl`     | One `{ id, input }` JSON object per line.                                                                                                          |
| `labels.jsonl`     | One `{ id, checks }` JSON object per line, matching `inputs.jsonl` IDs. Each check fixes `stage`, `unitId`, `predicate`, and `expected` (boolean). |

Authoring rules:

- Local files must stay inside the case directory.
- To reuse inputs across cases, set `dataset.shared` to a versioned folder under `datasets/`. Set `dataset.sharedLabels: true` to share labels as well (see [notes-v1](datasets/notes-v1)). Joined sample IDs must match exactly.
- Every `e2e` sample must declare at least one check with `stage: "task"`.
- Bump `dataset.revision` and `case.revision` when changing the contract.
- Add a new grader under `graders/` when evidence needs a new interpretation. Export a numeric `revision` and a pure `grade(observation, check, params)` function returning `{ observed, evidence, duplicates?, reason? }`.

## Reading the report

- **Trial identity and verdicts**: Each trial records case/dataset revisions, `sampleId`, `round`, `trialId`, and `attemptId`. Business failures are never retried. Verdicts keep `pass`, `fail`, `unknown`, and `not_executed` separate. Confirmed end-to-end completion divides passing positive trials by all planned positive trials—never treat green component tests as an agent success rate.
- **Stage metrics and coverage**: Checks are grouped by case, scope, stage, and predicate. Each row keeps `not_executed` separate from `unknown` (`executed = planned - not_executed`). `coverage` divides known outcomes by executed opportunities; `plannedCoverage` keeps the fraction of all planned opportunities with known outcomes. Undefined denominators stay `null`.
- **Partial observations and duplicates**: Adapters can close individual stages (`completeByStage`) or confirm specific targets (`observedUnits`) so a later timeout preserves already-observed facts (e.g., a complete routing decision alongside a partial delivery window). Adapters without finer evidence fall back to the overall `complete` flag. Duplicate receipts are tracked as separate violations.
- **Latency and token costs**: The cost section separates queue, setup, execution, and endpoint latency. Operation token totals take precedence over constituent call totals, and request attempts are deduplicated by operation and call ID. Missing measurements stay `null`, with known lower bounds reported separately. Main usage is scoped strictly to the correlated Run.

## Regression suite (#263)

The 19-case engineering regression suite introduced in [#263](https://github.com/hi-harness/hi-harness/pull/263) (`evals/suite.json`, `evals/harness/`, `evals/controlled/`, and `evals/cases/PUBLIC-*.json`) remains intact and runs through `evals/regression.mjs`:

```sh
node evals/regression.mjs suite --list
node evals/regression.mjs suite --setup "$scratch/setup" --parallel 4 --out "$scratch/suite"
node evals/regression.mjs score --full-suite --out "$scratch/suite"
```

Keep engineering regression results separate from capability metrics until those cases are migrated into the directory-based catalog.
