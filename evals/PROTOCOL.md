# Loom Agent-Evaluation Experimental Protocol

> **Hypothesis Status: UNTESTED.**
>
> The hypothesis that Loom's explicit reactive capabilities, single-run component semantics, compile-time diagnostics (`LOOM_COMPILE_*`), and causal live inspection (`@loom-ui/inspect`) improve coding-agent task completion, repair efficiency, or context efficiency compared to established UI frameworks has **not** yet been experimentally tested.
>
> This repository intentionally contains **zero** fabricated agent benchmark runs and does **not** use the implementing agents' familiarity with Loom as evidence. What is verified today (`npm run eval`) is the **harness integrity**: every task's `starter/` fixture genuinely fails its independent acceptance suite, and every task's `reference/` solution genuinely passes the exact same acceptance suite and static compiler check.

---

## 1. Purpose & Evaluation Tasks

`evals/tasks/` defines four realistic, self-contained UI engineering tasks targeting failure modes common in reactive web UIs:

| Task | Category | Failure Mode / Requirement Tested |
|---|---|---|
| `01-validated-field` | Feature implementation | Numeric draft preservation (`""`, `"-"`, `"."`, `"-."`, `"12."`), live validation without clobbering user input, derived total, native `<form>.reset()` sync |
| `02-stale-search-result` | Async race bug repair | Ad-hoc `effect` + `Promise` -> `resource()` with `AbortSignal` cancellation, out-of-order stale resolution & rejection rejection, post-unmount write suppression |
| `03-leaked-subscription` | Resource leak repair | Leaked `window` listener, `setInterval`, and unowned `effect` inside conditional `<Show>` -> owner-scoped cleanup verified by `getRuntimeStats()` + `getDomRuntimeStats()` returning to exact baseline |
| `04-list-identity` | List identity & focus repair | Unkeyed `.map()` destroying DOM nodes & active input focus on reorder + missing duplicate-key hygiene -> keyed `<For>` preserving exact `===` DOM identity, focus, and `LOOM_RUNTIME_DUPLICATE_KEY` hygiene |

Each task folder contains:
- `PROMPT.md`: The exact, standardized problem statement and DOM/API contract shown to an evaluated agent.
- `starter/index.tsx`: The initial buggy or incomplete component provided in the agent's workspace.
- `reference/index.tsx`: A hidden gold reference implementation used only to validate the acceptance harness (never exposed to evaluated agents).
- `acceptance.ts`: Independent automated assertions executed verbatim against candidate solutions (never visible or editable by evaluated agents during a trial).

---

## 2. Experimental Arms

To isolate **framework/semantic effects** from **diagnostic/inspection tooling effects**, a valid evaluation SHOULD run three arms on identical task prompts and equivalent DOM acceptance suites:

1. **Arm A — Baseline Framework (e.g., React 19 + React Compiler or SolidJS):**
   - Equivalent starter fixtures containing the analogous baseline bugs/gaps and identical DOM `data-testid` contracts.
   - Standard TypeScript (`tsc --noEmit`) + Vitest feedback loop.
2. **Arm B — Loom (Core Semantics Only, No Inspector):**
   - Loom starter fixtures (`evals/tasks/*/starter/index.tsx`) with `tsc --noEmit`, `@loom-ui/compiler`, and Vitest, but without `@loom-ui/inspect` CLI (`loom-inspect`).
3. **Arm C — Loom + Structured Inspection (`@loom-ui/inspect`):**
   - Identical to Arm B, plus `loom-inspect check --json` and live `loom-inspect live` (`graph`, `slice`, `explain`, `trace`, `diagnostics`).

Comparing Arm B vs. Arm A isolates semantic/API ergonomics; comparing Arm C vs. Arm B isolates structured diagnostics and minimal causal inspection.

---

## 3. Workspace Isolation & Execution Rules

Every single trial `(model, arm, task, seed)` MUST execute under strict isolation:

1. **Fresh Workspace:** Start from a clean temporary git worktree containing ONLY the task's `starter/` code, `PROMPT.md`, workspace config, and pre-installed locked dependencies (`package-lock.json`).
2. **Hidden Acceptance & Reference Files:** `reference/` and `acceptance.ts` MUST NOT exist inside the agent's readable filesystem during the trial. Acceptance checks run in an external grader harness after the agent signals completion (or as a black-box pass/fail command without exposing assertion source if multi-iteration repair is being measured).
3. **Matched Documentation Budget:** Because frontier models have extensive pretraining exposure to React and zero pretraining exposure to Loom, provide each arm with a concise, token-matched API/semantics reference sheet (e.g. ~2,000–3,000 tokens). Record exact documentation token counts in trial metadata.
4. **Pinned Runtime Controls:** Pin exact model identifier, reasoning/thinking settings, temperature, system prompt template, allowed toolset, maximum turn limit (e.g., 25 turns), and wall-clock timeout (e.g., 10 minutes per task) identically across all arms.
5. **No Cross-Trial Leakage:** Do not reuse conversation history, memory caches, or edits across trials or across tasks within a zero-shot run.

---

## 4. Metrics & Reporting

Record the following metrics for **every** trial in machine-readable JSONL and report full distributions across at least `N >= 5` independent trials per `(model, arm, task)` cell:

| Metric | Definition |
|---|---|
| **Completion Rate (`pass@1`, `pass@k`)** | Fraction of trials passing 100% of independent `acceptance.ts` assertions AND `tsc --noEmit` (plus zero `loom-inspect check` errors for Loom arms). |
| **Regression Rate** | Fraction of trials that break a pre-existing passing behavior (e.g. breaking submit while fixing reset, or introducing a leak while fixing stale async). |
| **Repair Iterations** | Number of edit -> verify cycles (typecheck/compile/test/inspect invocations followed by source edits) required to reach final submission. |
| **Wall-Clock Elapsed Time** | Total elapsed seconds from initial prompt dispatch to final agent submission. |
| **Token Consumption** | Separate counts for `input_tokens`, `cached_input_tokens`, `output_tokens`, and reasoning tokens (if reported by provider). |
| **Inspection Context Size** | Total characters/tokens returned by inspection/diagnostic commands (`loom-inspect check`, `slice`, `explain`) vs. raw file/log reads, testing whether targeted causal slices avoid whole-app dumps. |
| **Failure Taxonomy** | Categorized root cause for every failed trial (compile error, type error, missed edge case, leak, DOM identity break, timeout/loop). |

Report medians, interquartile ranges (IQR), min/max, and pass rates—never cherry-picked single runs.

---

## 5. Contamination, Familiarity & Confounder Controls

1. **Pretraining Familiarity Asymmetry:**
   - Public models have seen millions of React/TypeScript files during pretraining and **zero** Loom files. A raw comparison without documentation is biased against Loom; conversely, an overly prescriptive Loom doc that effectively gives away task solutions biases in favor of Loom.
   - **Control:** Audit all provided reference docs to confirm they contain generic API documentation only (never task-specific recipes for discount validation, telemetry panels, or task-list editors), and evaluate both **zero-shot (docs-only)** and **post-warmup (1 unrelated tutorial task)** regimes separately.
2. **Implementing-Agent Disqualification:**
   - Any agent session or human contributor involved in authoring Loom's implementation or eval fixtures MUST NOT be used as an evaluation subject.
3. **Hidden-Check Integrity:**
   - Do not evaluate agents on tests whose source code is inside the workspace if claiming generalization. Run the black-box grader out-of-band after submission, or clearly distinguish *black-box test-guided repair* from *single-shot specification compliance*.
4. **Harness Regression Guard:**
   - Before running any agent study, execute `npm run eval` and confirm that all `starter/` fixtures fail with the expected failure mode and all `reference/` fixtures pass 100%.

---

## 6. Verifying the Evaluation Harness

```bash
npm --workspace=@loom-ui/evals run typecheck
npm run eval
```

Running `npm run eval` executes `evals/test/eval-harness.test.ts` (verifying all 4 tasks' `starter/` fail and `reference/` pass) and `evals/test/debug-workflow.test.ts` (verifying the end-to-end static + live debugging workflow documented in `docs/diagnostics.md`).
