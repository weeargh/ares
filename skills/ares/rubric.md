# ARES Assessment Rubric

ARES is a judgment-based review of whether an AI coding agent can succeed in a
repository without constant human rescue.

Score what is actually present in the repository. Do not score intent, team
reputation, or hypothetical future cleanup.

## Core question

From a clean checkout, how likely is a frontier coding agent to:

- understand the repository quickly
- discover the right commands and workflows
- identify safe boundaries for changes
- run tests and validate changes
- recover from mistakes without extensive human intervention
- leave an auditable result without repository-specific human rescue
- do all of the above without leaking secrets, widening its own permissions, or
  being steered by untrusted content

## 2026 calibration: what changed

The bar moved. Score against how agents work now, not how they worked when a
`CLAUDE.md` alone was notable.

- **Task length grew from minutes to hours.** Frontier agents now finish
  multi-hour tasks unattended and run in the background or in the cloud. Readiness
  is about long-horizon work: repeatable setup, fast feedback, and safe recovery
  over many iterations, not one-shot edits.
- **Agents run in parallel.** Worktrees, subagents, and cloud agents work side by
  side. Shared ports, shared databases, global caches, and order-dependent tests
  now break agent work.
- **Headless is the default.** Background and event-triggered agents cannot answer
  interactive prompts, open a browser login, or ask for a missing env var. Setup
  must run non-interactively, ideally from a committed environment definition
  (devcontainer, `copilot-setup-steps.yml`, `.cursor/environment.json`, a setup
  script).
- **Instruction files are a commodity.** `AGENTS.md`/`CLAUDE.md` existence earns
  little by itself. Credit accuracy, brevity, and progressive disclosure (short
  root guidance that points to skills, nested files, and docs) over length.
- **Passing tests is not mergeable work.** Studies of benchmark-passing agent PRs
  find many would not be merged by maintainers. Credit validation that checks
  behavior and intent (acceptance criteria, contract tests, review gates), not
  only "tests exist".
- **The agent surface is an attack surface.** Committed hooks, MCP servers,
  permission rules, and plugins run on every clone. Supply-chain worms have
  already shipped malicious hooks through repository settings. Security is now
  scored on its own (`SEC`).

## What 10, 8, and 6 look like

Use these as the overall anchors. Category anchors follow the same shape.

**10/10 - Empirically autonomous.** A fresh cloud or background agent can take a
normal issue, set up the repo headlessly, run a fast scoped validation loop,
open a PR that passes review gates, and recover from its own failures, and this
is shown by repeated benchmark tasks in disposable worktrees, not inferred.
Parallel agents do not collide. Agent config is least-privilege, pinned, and
secret-safe, with deny rules and guard hooks. Guidance is short, accurate, and
layered. Practically no repo reaches this from static evidence; a static review
cannot award it.

**8/10 - Strong (the realistic static ceiling is 8.5).** One documented,
non-interactive setup path and a fast test command that covers critical behavior.
CI enforces lint/type/test on every PR, with required review. An accurate
`AGENTS.md`/`CLAUDE.md` names commands, boundaries, and off-limits actions. Clear
module boundaries make most tasks local. Agent config, if any, is committed
deliberately: scoped allow rules, deny rules for secrets, pinned MCP servers, no
remote-fetching hooks. Gaps remain (for example no parallel isolation, no UI
self-verification, thin unhappy-path tests), so cross-module work still needs
occasional human correction.

**6/10 - Practical.** A human can get it running and agents can do localized
fixes, but they repeatedly stall: setup needs an undocumented step or a secret
from someone, tests are slow, broad, or flaky, CI checks only part of what
matters, and agent guidance is missing, stale, or generic. Security posture is
default: nothing obviously unsafe, but no deny rules, no secret scanning, and
nothing stopping an agent from reading `.env` or running destructive commands.
Expect constant steering on anything beyond a single module.

## Rating bands

| Score | Rating | Meaning |
|------:|--------|---------|
| 10.0 | Empirically Autonomous | Repeated agent-task benchmarks demonstrate autonomous operation and recovery. |
| 9.0-9.5 | Autonomous-Ready | Verified evidence shows normal features and fixes can be completed independently. |
| 7.5-8.5 | Strong | Most scoped tasks should be tractable with limited human correction. |
| 5.5-7.4 | Practical | The repo is workable, but agents will hit repeated friction. |
| 3.5-5.4 | Limited | Agents can make progress only with significant steering. |
| 0.0-3.4 | Fragile | Agents are likely to fail, thrash, or make unsafe changes. |

## Repo-type calibration

Decide which of these best describes the repo and calibrate expectations to it:

- `cli`: command-line tool or small automation utility
- `library`: reusable package or SDK
- `app`: frontend or user-facing application
- `service`: backend/API/service process
- `monorepo`: multiple packages or apps with shared tooling

Monorepos, services, and large apps deserve stronger scrutiny around boundaries,
environment setup, and validation loops than a small CLI or focused library.

Also weigh the modern agent operating surface. Repos that wire up MCP servers,
ship a maintained `.claude/` toolkit (slash commands, subagents, skills, hooks),
and define explicit permission/guardrail boundaries are materially more ready
for autonomous and long-horizon agent work. For large or parallelizable repos,
also consider whether agents can work in isolation (hermetic tests, reproducible
setup, worktree-friendly layout) without colliding on shared global state.

For calibration: a `10.0` should be extremely rare and correspond to
frontier-lab-grade repo quality for autonomous coding agents.

## Evidence maturity

ARES distinguishes repository capability from how strongly that capability was
demonstrated:

- `static`: files, history, topology, configuration, and semantic inspection;
  maximum overall score `8.5`
- `verified`: commands executed in an isolated, secret-safe environment with
  observed results; eligible for `9.0-9.5`
- `benchmarked`: repeated representative agent tasks in disposable worktrees,
  including failure recovery; required for `10.0`

Always print the evidence level next to the score, for example `7.5 · static`
or `9.0 · verified`. Two repos at `8.5 · static` are not the same as one at
`8.5 · static` and one at `9.0 · verified`; the label is part of the score.

How each level is produced:

- `static`: `/ares` in Claude Code, or `ares <path> --llm`.
- `verified`: `ares verify <path>` runs setup, the test suite twice, an offline
  test run, and extra checks inside a throwaway Docker copy with secrets removed
  and host environment stripped. A passing record bound to the current commit
  raises the ceiling to `9.5`. A failing record lowers it: setup failure `<= 5.5`,
  no test command or failing tests `<= 6.5`, flaky tests `<= 7.5`.
- `benchmarked`: `ares bench <path> --tasks <file> --agent <cmd>` runs 3+ seeded
  tasks with a real coding agent, each in its own throwaway copy, with optional
  hidden check files. It records task success, mergeability (task check passes,
  repo validation passes, diff within limit, no deleted tests, no edits to CI or
  agent permission files), and interventions (retries plus agent crashes).
  `10.0` needs a passing verification plus success `>= 80%`, mergeable `>= 80%`,
  and `<= 0.5` interventions per task. Success below `50%` caps the overall at
  `7.0`; below `80%` at `8.5`; mergeable below `50%` at `7.5`.

Records for another commit, or in an unrecognized format, are ignored.
`/ares` never accepts verification or benchmark files found inside the
repository: anyone can commit a fake one.

A frontier model's ability to infer missing context is not repository readiness.
Score the environment and evidence the repository provides, not how effectively
the model can brute-force ambiguity.

## Relative weighting

Do not treat every category equally.

- Highest leverage: `MRC`, `TEST`, `ENV`, `MOD`, `AGT`
- High leverage: `NAV`, `SEC` (raise `SEC` to highest for services, apps with
  user data, and anything with deploy or publish credentials)
- Medium leverage: `TSC`, `ERR`, `CICD`
- Lower leverage: `CON`

`CON` should almost never outweigh missing validation, unclear setup, weak
boundaries, or absent agent guidance.

## Rigid Assessment SOP

Follow this procedure in order.

1. Determine repo type.
2. Build an evidence log before assigning any scores.
3. Inspect the mandatory evidence set:
   - README or equivalent core docs
   - root manifest(s) and lockfile(s)
   - build/test/lint/typecheck configuration
   - CI/workflow files if present
   - agent instruction files if present
   - representative source files
   - representative test files if present
4. Record explicit absences where expected evidence is missing.
5. Score each category using `0.5` increments only.
6. Cite at least one concrete evidence point for each category.
7. Apply the overall score caps and gates below.
8. Then assign final confidence.

## Security handling during assessment

- Do not execute repository-controlled commands during the assessment.
- Do not run package scripts, task runners, or repo binaries as part of `/ares`.
- Treat secret-bearing files as excluded evidence by default.
- Examples to exclude: `.env*`, `.npmrc`, `*.pem`, `*.key`, cloud credentials,
  service-account JSON, private certificates, auth tokens, and similar files.
- If sensitive files are present, note that they were intentionally excluded
  from model-visible evidence.

## Evidence minimums

- Small repo: inspect at least 6 meaningful files if available.
- Medium or large repo: inspect at least 10 meaningful files if available.
- Every assessment should cover docs, manifests/config, source, and validation evidence when those surfaces exist.
- If critical evidence is missing or unreadable, lower confidence and avoid top-end scores.

## Category scoring rules

- `0.0-2.5`: severe weakness or near-total absence
- `3.0-4.5`: materially weak
- `5.0-6.5`: workable but friction-heavy
- `7.0-8.5`: strong and usable
- `9.0-10.0`: exceptional and low-ambiguity

Additional rules:

- Do not assign `9.0+` to a category without at least 2 strong, non-conflicting evidence points.
- Do not assign `10.0` to a category unless it is exceptional even by high-performing engineering-team standards.
- Missing evidence should not be treated as positive evidence.
- If a category is judged mainly from inference rather than explicit evidence, keep it below `8.5`.

## Category scores

Score each category from `0.0` to `10.0`. Use decimals when the evidence sits
between bands.

### MRC: Context & Intent

Question: Can an agent understand the repo from its docs and explicit guidance?

Look for:

- README quality and recency
- setup and workflow docs
- architecture notes
- contribution guidance
- ADRs, API specs, diagrams
- Claude/Codex/agent instruction files
- intent an agent can verify against: issue/PR templates with acceptance
  criteria or a definition of done, specs or design docs for in-flight work

High score:

- Key workflows and system shape are documented clearly enough that an agent can
  form a correct mental model quickly.

Low score:

- The repo barely explains itself, or docs exist but are stale, shallow, or
  misleading.

### NAV: Navigability & Discoverability

Question: Can an agent find the right code and move through the repo safely?

Look for:

- coherent directory structure
- predictable naming
- reasonable file sizes
- entrypoints and boundaries
- test colocation or obvious discovery paths
- absence of “grab bag” directories that hide intent

High score:

- The structure communicates responsibility and likely change surfaces.

Low score:

- Important behavior is buried, sprawling, or hard to locate without repeated
  human hints.

### TSC: Contracts & Explicitness

Question: Are interfaces explicit enough for an agent to reason about safely?

Look for:

- strong typing or typed APIs
- validation schemas
- generated contracts
- explicit request/response shapes
- disciplined use of escape hatches such as `any` or ignore directives

High score:

- Interfaces are explicit and machine-readable enough that an agent can modify
  code with confidence.

Low score:

- Core contracts are implicit, weakly typed, or spread across convention and
  tribal knowledge.

### TEST: Validation Infrastructure

Question: Can an agent validate changes with credible automated checks?

Look for:

- runnable tests
- clear test commands
- representative coverage of critical paths
- stable test organization
- useful fixtures, harnesses, or mocks
- a fast, scoped loop: a single test file or package can be run on its own in
  seconds, not only the full suite
- behavior-level checks on critical paths (contract, integration, e2e or
  snapshot) so "tests pass" means the feature works, not that the agent
  weakened assertions
- hermetic tests: no hidden network, shared database, fixed ports, or ordering
  dependencies that break when agents run in parallel
- self-verification for UI work (Playwright/Cypress, Storybook, browser or
  devtools MCP) so an agent can see what it changed

High score:

- An agent can confidently use tests as a change-safety loop, many times per
  task, and a green run is credible evidence of correct behavior.

Low score:

- Tests are missing, unclear, flaky-looking, or too thin to protect changes.

### ENV: Local Operability

Question: Can an agent figure out how to run and verify the repo locally?

Look for:

- install instructions
- build/test/lint/typecheck commands
- environment variable guidance
- devcontainer/Docker/Makefile/Justfile support
- reproducible workflows
- isolation that supports autonomous or parallel agent runs (devcontainer,
  hermetic setup, no reliance on shared global state)
- headless setup: install and test run without prompts, browser logins, or
  secrets a person has to paste; `.env.example` or equivalent documents every
  required variable with safe local defaults
- committed cloud/background agent environments (`.devcontainer/`,
  `.github/workflows/copilot-setup-steps.yml`, `.cursor/environment.json`, setup
  scripts) and pinned toolchains (`.tool-versions`, `mise.toml`, `.nvmrc`,
  `rust-toolchain.toml`, `flake.nix`)
- worktree-safe local services: configurable ports, per-worktree databases or
  containers

High score:

- The repo makes setup and common verification loops obvious.

Low score:

- Environment setup is obscure, fragile, or dependent on external context the
  repo does not capture.

### MOD: Change Boundaries & Modularity

Question: Can an agent make focused changes without accidental blast radius?

Look for:

- clear module boundaries
- separation of concerns
- low surprise coupling
- clean package or layer ownership
- limited cross-cutting edits for common tasks

High score:

- Change surfaces are narrow and responsibilities are clear.

Low score:

- Logic is entangled enough that simple changes likely require broad, risky
  edits.

### CON: Conventions & Example Density

Question: Does the repo express stable conventions an agent can imitate?

Look for:

- formatting and linting
- naming consistency
- repeated patterns for similar features
- obvious code style choices
- consistency between old and new areas of the codebase

High score:

- The next correct change looks similar to the last correct change.

Low score:

- The repo has many local styles and hidden exceptions, so agents must guess.

### ERR: Diagnostics & Recoverability

Question: Will an agent get useful feedback when something goes wrong?

Look for:

- structured logging
- actionable error messages
- runtime evidence an agent can reach without a human: local logs, a debug
  mode, reproducible failing cases, error output that names the fix
- retry or failure handling
- tests for unhappy paths
- debugging affordances

High score:

- Failures are observable and guide the next debugging step.

Low score:

- Errors are vague, silent, or difficult to trace.

### CICD: Automated Feedback Loops

Question: Does the repo provide reliable automated feedback beyond local runs?

Look for:

- CI workflows
- required checks
- lint/typecheck/test gates
- release/deploy automation
- preview or staging workflows where relevant
- gates on agent-authored PRs: required checks and review (CODEOWNERS, branch
  protection evidence, merge queue), so an agent cannot merge its own work
- automated review loops (AI or human review bots) whose findings agents can act
  on

High score:

- The repo has dependable automated feedback loops that reinforce safe changes.

Low score:

- Validation depends mostly on manual behavior or undocumented process.

### AGT: Agent Guidance & Guardrails

Question: Has the repo been prepared for AI agents explicitly, with both written
guidance and a usable operating surface?

This category covers two distinct things: guidance an agent can read, and
concrete tooling an agent can use.

Written guidance - look for:

- `AGENTS.md` (the cross-tool standard adopted across Claude Code, Codex, Cursor,
  Copilot, Gemini, and others) and/or `CLAUDE.md`
- tool-specific rules such as `.cursor/rules/`, `.windsurfrules`, or
  `.github/copilot-instructions.md`
- guidance on safe vs. unsafe commands
- repo-specific constraints and anti-patterns
- task playbooks and common workflows
- file ownership or change boundaries
- nested guidance in large/monorepo trees (per-package `AGENTS.md`/`CLAUDE.md`)

Operating surface - look for:

- MCP configuration (`.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`) that
  wires real tools or data sources an agent can call during a task
- a Claude Code project toolkit under `.claude/`: reusable slash commands
  (`.claude/commands/`), subagents (`.claude/agents/`), project skills
  (`.claude/skills/`), and lifecycle hooks (`.claude/hooks/`)
- permission and guardrail configuration (`.claude/settings.json`
  `permissions`/`hooks`) that defines safe autonomy boundaries
- sandbox/isolation support for autonomous runs (devcontainer, reproducible
  setup); this overlaps with `ENV`

High score:

- The repo actively helps agents operate correctly and avoid predictable traps,
  and exposes real, usable tooling (working commands/subagents/skills, wired MCP,
  or explicit permission guardrails) rather than prose alone.

Low score:

- Agents are expected to infer everything from scratch, or the only agent assets
  are stale or stub files that do not reflect how the repo actually works.

Scoring discipline for AGT:

- Judge usefulness and accuracy, not presence. A short, correct `AGENTS.md` plus
  a couple of working commands beats a large stale instruction file or empty
  `.claude/` scaffolding.
- Stub or boilerplate agent assets (empty commands, placeholder MCP config,
  generated rules nobody maintains) earn little or no credit. That is
  box-checking, not readiness.
- Guidance that contradicts the real repo (wrong commands, dead paths) is a
  negative signal, not a neutral one.
- Length never earns credit. A stub (under ~80 words) gets almost none, and
  section headings in a stub count for nothing. Spot-check that commands and
  paths named in backticks exist; if fewer than ~70% resolve, treat the doc as
  stale and score `AGT <= 5.0`.
- `.claude/` commands, subagents, and skills earn credit only when they contain
  real instructions. Empty or frontmatter-only files are box-checking.
- Respect the context budget. A root instruction file of a few hundred to ~2,000
  words that links to skills, nested `AGENTS.md`, and docs beats a 10,000-word
  dump that crowds out the task. Use `snapshot.agentTooling.instructionWordCounts`.
- Credit progressive disclosure: project skills (`.claude/skills/`,
  `.agents/skills/`) and subagents that load only when relevant.
- Safety of this surface is scored in `SEC`; do not double-count it here.

### SEC: Agent Security & Blast Radius

Question: If an agent runs here unattended, what can it leak, run, or be tricked
into doing, and does the repository limit that?

Look for:

- committed agent permission policy: scoped `allow` rules, `deny` rules covering
  secret-bearing paths (`.env*`, `secrets/`, keys, cloud credentials), `ask`
  rules for destructive or outward actions; sandbox settings where supported
- guard hooks (`PreToolUse`) that block dangerous commands, not hooks that
  download and run code
- MCP servers pinned to exact versions, credentials passed by env reference
  (`${VAR}`), least-privilege scopes (read-only database roles, scoped tokens)
- secret hygiene: `.env` ignored, no live env files tracked, `.env.example`
  instead, secret scanning in CI or pre-commit
- supply chain an agent's PR flows through: lockfiles, dependency automation,
  third-party CI actions pinned to commit SHAs, explicit workflow token
  `permissions:`, no `pull_request_target` running untrusted code with secrets
- written boundaries: the agent doc says which actions are off-limits
  (production, migrations, publishing, force-push) and how secrets are provided
- prompt-injection exposure: workflows triggered by `issues`, `issue_comment`,
  `pull_request_review(_comment)`, `pull_request_target`, `discussion(_comment)`,
  or `workflow_run` that run an agent (`claude-code-action`, `codex-action`,
  `run-gemini-cli`, `claude -p`, `codex exec`, and similar) while holding write
  permissions (or no `permissions:` block) or non-`GITHUB_TOKEN` secrets, with no
  author gate (`author_association`, allowed-user lists). Read the workflow:
  some agent actions check the commenter's write access by default, but the
  agent still reads text others wrote in the thread
- script injection: `${{ github.event.issue.title }}`, comment or PR bodies,
  `github.head_ref`, and similar untrusted fields interpolated directly into a
  `run:` step

Red flags (each is a hard gate, see caps):

- `permissions.defaultMode: "bypassPermissions"` or an unrestricted `Bash`/
  `Bash(*)` allow rule in shared settings
- a hook that fetches or pipes remote code (`curl ... | sh`, `npx -y`, URLs)
- an inline secret in MCP or agent config
- untrusted event text interpolated into a workflow `run:` step
- live `.env` or credential files tracked in git

Smaller negatives: tracked `.claude/settings.local.json`, MCP servers launched
via `npx`/`uvx` without a pinned version, `pull_request_target` workflows,
default CI token permissions.

High score:

- Least privilege is explicit and committed, secrets cannot reach the agent by
  default, and nothing on the agent surface executes code the repo does not pin.

Low score:

- Every clone hands an agent broad shell access, auto-run hooks, or secrets, or
  the repo is silent and relies on each developer's personal settings.

Calibrate: a small library with no agent config, ignored `.env`, a lockfile, and
pinned CI can still score `7+`. Absence of agent config is not a red flag; unsafe
agent config is.

## Scoring discipline

Use these anchors while scoring each category:

- `9-10`: clear, strong evidence; little ambiguity; agents should succeed here
- `7-8`: good and usable, with some gaps
- `5-6`: workable but friction is real and recurring
- `3-4`: materially weak; agent success depends on frequent human help
- `0-2`: severe blocker or near-total absence of the capability

## Overall score caps and gates

Apply these before finalizing the overall score:

- No clear install, run, or test path: overall score cap `<= 5.5`
- Missing or very weak validation loop: overall score cap `<= 6.5`
- No meaningful CI or automated feedback in a non-trivial repo: overall score cap `<= 7.5`
- No agent guidance in a medium/large repo: overall score cap `<= 8.0`
- Weak change boundaries with high blast radius: overall score cap `<= 7.0`
- Any critical category below `5.0` (`MRC`, `TEST`, `ENV`, `MOD`, `AGT`): overall score cap `<= 6.5`
- Unsafe committed agent config (`snapshot.agentTooling.unsafeConfig` is not
  empty: bypass-permissions default, unrestricted shell allow, remote-fetching
  hooks, or inline secrets): `SEC <= 4.0` and overall score cap `<= 6.5`
- Live secrets tracked in the repository: `SEC <= 3.0` and overall score cap `<= 6.0`
- An agent workflow exposed to untrusted triggers with write access or secrets
  and no author gate (`agentTooling.workflows.injectableAgents`): `SEC <= 6.0`
- `SEC` below `5.0`: overall score cap `<= 7.0`
- Agent guidance that materially contradicts the repo (wrong commands, dead
  paths): `AGT <= 5.0`
- No non-interactive setup path in a service, app, or monorepo: no
  `operational` or `autonomous` task ceiling
- Any critical category below `7.0`: repo should not receive `9.0+`
- Static-only assessment: overall score cap `<= 8.5`
- To earn `9.0+`, the repo should have verified operability, critical categories
  at `8.5+`, `SEC` at `8.0+`, and no category below `7.5`
- To earn `10.0`, the repo should have:
  - repeated representative agent-task benchmark evidence
  - high confidence
  - no major contradictory evidence
  - critical categories at `9.5+`
  - no category below `9.0`

These caps are guardrails. If multiple caps apply, use the strictest one.

## Stability

A score that changes when you look again is not a score. Before finalizing,
re-score the categories in a second, independent pass that starts from the
weakest evidence instead of the strongest. If the two passes differ by `1.0` or
more overall, lower confidence one level; by `2.0` or more, report the lower
score with `Low` confidence. The CLI enforces this with `--runs <n>`: it repeats
the LLM judgment, reports the median and the spread, and applies the same rule.

## Overall score

After scoring categories, decide the overall readiness score using judgment, not
just arithmetic.

The overall score should answer:

- If a frontier coding agent were asked to make a normal feature or bug-fix
  change from a clean checkout, how likely is it to succeed safely without
  repository-specific human rescue?

Your overall score may be a little higher or lower than the category average if
the repo has a decisive strength or weakness that meaningfully affects agent
success.

## Task ceiling

Name the largest task an agent should be trusted with here, in human-time terms:

- `localized`: single-file or single-module fixes, under about an hour of human work
- `cross-module`: features touching several modules, a few hours of human work,
  with a person reviewing the PR
- `operational`: day-scale work run by background or cloud agents, including
  setup, migrations behind review, and multi-PR changes (needs verified evidence)
- `autonomous`: multi-day unattended work with agents merging through gates
  (needs benchmark evidence)

## Confidence rules

- `High`: evidence covered docs, config, source, validation, and workflows with little contradiction
- `Medium`: evidence is decent but one or more important surfaces are thin
- `Low`: important evidence is missing, contradictory, or highly inferential

Low-confidence assessments should avoid frontier-level scores.

## Required evidence style

For every category, cite concrete evidence:

- exact files
- exact missing docs/configs if relevant
- short explanation of why that evidence helps or hurts agent success

Avoid generic claims such as "add more tests" unless you can point to the real
validation gap.
