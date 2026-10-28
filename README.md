# ARES (Agentic Readiness Evaluation Score)

AI-native codebase assessment for Claude Code.

ARES installs a `/ares` skill into Claude Code, then gives Claude a structured
playbook for reviewing a repository the way an experienced agentic-readiness
reviewer would. The main product is not a lint pass. It is a rubric-driven,
evidence-backed repo assessment that ends with:

- a short summary inside Claude Code
- a full markdown report written into the repository

ARES also keeps the original deterministic local scanner as a secondary tool for
teams that want an offline structural pass or machine-readable baseline output.

## Install

```bash
npm install -g ares-scan
```

If the npm package is not yet published or you want the latest GitHub version:

```bash
npm install -g github:weeargh/ares
```

The npm install automatically installs a personal Claude Code skill at:

```bash
~/.claude/skills/ares
```

If the skill already exists, install will leave your current local copy in
place. To reinstall or refresh it explicitly:

```bash
ares install-skill
```

## Public Usage

Once installed, a user can open Claude Code in any repository and run:

```text
/ares
```

That triggers the bundled ARES skill from `~/.claude/skills/ares`, produces a
short in-chat assessment summary, and writes a full markdown report into the
repo.

## Security Posture

The Claude Code `/ares` skill is hardened to stay read-first:

- it does not run repo package scripts, task runners, builds, or tests
- it does not silently overwrite an existing installed skill on npm install
- it reads agent config (hooks, MCP servers, plugins, setup scripts) as text
  and never executes or connects to it
- it excludes common secret-bearing files such as `.env*`, `.npmrc`, private
  keys, and credential-like files from model-visible evidence by default

## Claude Code Workflow

Open Claude Code in a repository and run:

```bash
/ares
/ares docs/agentic-readiness.md
```

What `/ares` does:

- inspects the current repository with Claude Code tools
- builds an adaptive inspection plan from repository size and topology
- reads entrypoints, boundaries, git hotspots, representative source and tests
- runs an adversarial contradiction pass before scoring
- scores the repo against the ARES rubric
- explains strengths, weaknesses, and likely agent failure modes
- writes a full local markdown report

Default report path: `ares-report.md`

The in-chat summary should include the saved report as a clickable file link,
for example `[ares-report.md](/absolute/path/to/repo/ares-report.md)`.

`/ares` should also identify the installed ARES version in the chat summary and
in the written report. If the installed skill is behind the latest published
release, it should prompt the user to update first.

## How The Assessment Works

ARES is designed around judgment, not just file detection.

The bundled `/ares` skill tells the user's frontier model to:

1. generate a secret-safe repository snapshot and adaptive inspection plan
2. inspect every major surface plus topology-stratified source and test evidence
3. trace representative change paths and hunt for contradictions
4. score only after building an evidence ledger
5. apply readiness gates and evidence maturity limits
6. produce a concise verdict and full markdown report

The rubric asks questions like:

- Can an AI coding agent understand this repo quickly?
- Can it discover how to run, test, and change the code safely?
- Are the boundaries, workflows, and instructions explicit enough?
- How likely is Claude Code to succeed here without constant human rescue?

The assessment uses evidence from the actual repository and is expected to cite
real files in the report.

## Deterministic Scanner

The shell CLI remains available if you want a local structural scan alongside
the AI-native review.

```bash
ares scan <path>                # Scan and print terminal output
ares <path> --md                # Alias: save markdown report to ares-report.md
ares <path> --json              # Save JSON report to ares-report.json
ares <path> --out report.md     # Save to a specific file
ares <path> --type service      # Override repo type detection
ares <path> --category MRC,TEST # Run selected categories only
ares <path> --quiet             # Suppress terminal output
ares <path> --llm               # Judge deep repository evidence with your own LLM command
```

Examples:

```bash
ares scan .
ares . --md
ares . --json --out ares-report.json
```

## Verified and Benchmarked Scores

Static review tops out at `8.5`. Every score is printed with its evidence
level, for example `7.5 · static`, and higher levels need real runs:

```bash
ares verify .                     # setup + tests in a throwaway Docker copy -> ares-verify.json
ares bench . --tasks ares-tasks.json --agent "claude -p --permission-mode acceptEdits" \
  --pass-env ANTHROPIC_API_KEY    # seeded agent tasks -> ares-bench.json
ares . --llm --runs 3 --verification ares-verify.json --benchmark ares-bench.json
```

- `verify` unlocks up to `9.5 · verified`. A failing setup or test run lowers
  the score instead.
- `bench` unlocks `10.0 · benchmarked` when agents succeed on `>= 80%` of
  tasks, `>= 80%` are mergeable, and they need `<= 0.5` interventions per task.
  See [docs/benchmark.md](docs/benchmark.md).
- `--runs 3` repeats the LLM judgment, reports the spread, and lowers
  confidence or the score when runs disagree.

These are the only ARES commands that execute repository code. They run in
throwaway copies with secret files removed and host environment variables
stripped, inside Docker unless you pass `--sandbox host`.

## Rubric Categories

ARES scores 11 categories:

- `MRC`: Context & Intent
- `NAV`: Navigability & Discoverability
- `TSC`: Contracts & Explicitness
- `TEST`: Validation Infrastructure
- `ENV`: Local Operability
- `MOD`: Change Boundaries & Modularity
- `CON`: Conventions & Example Density
- `ERR`: Diagnostics & Recoverability
- `CICD`: Automated Feedback Loops
- `AGT`: Agent Guidance & Guardrails
- `SEC`: Agent Security & Blast Radius

The Claude Code skill uses these categories as judgment prompts. The
deterministic scanner uses the scoring rules in
[docs/rubric.md](docs/rubric.md).

## What `/ares` Produces

Inside Claude Code:

- overall score and rating
- strongest areas
- biggest risks
- first fixes to make
- assessment confidence and task ceiling

Written to the repo:

- executive summary
- category-by-category scorecard
- strengths and gaps
- likely agent failure modes
- prioritized fixes
- safe starting commands for future agents

## What The Scanner Does

- scans locally without network access
- walks tracked and untracked repo files
- classifies files by role
- detects common language and tooling markers
- identifies git hotspots, risk signals, and documentation/tooling contradictions
- maps top-level surfaces, relative import edges, and source-to-test relationships
- builds a bounded, secret-safe evidence bundle with representative excerpts
- applies heuristic analyzers per category
- emits terminal, Markdown, or JSON output
- reports package summaries for monorepos

## What ARES Does Not Claim

- It does not guarantee task success.
- It does not replace code review, security review, or runtime validation.
- The scanner does not run the application.
- The `/ares` skill should only claim what it can support with repo evidence.
- Static assessments are capped at `8.5`; higher scores require verified or
  benchmark task evidence.

## User-Provided LLM Judgment

The deterministic scanner remains an offline structural baseline. With `--llm`,
ARES instead asks the user's configured model to judge a bounded evidence bundle
and rescore every category.

The model receives repository inventory, heuristic priors, git hotspots, risk
signals, contradictions, and selected file excerpts. It must return structured
assessment JSON. ARES validates citations, normalizes scores, and applies hard
caps before rendering the report.

Repository excerpts are passed to the configured command through `stdin`. Use a
model command and privacy posture appropriate for the repository. Common
secret-bearing paths are excluded, but ARES cannot guarantee that source files
contain no embedded sensitive values.

Example:

```bash
ARES_LLM_COMMAND="your-llm-command" ares . --llm
```

The command must read the assessment prompt from `stdin` and return the JSON
object requested by that prompt on `stdout`.

## Programmatic Use

```js
import {
  collectEvidence,
  generateAssessmentMarkdown,
  generateMarkdown,
  installClaudeSkill,
  runAssessmentLLM,
  scan,
} from "ares-scan";

installClaudeSkill();

const result = scan("/path/to/repo");
console.log(result.overallScore);
console.log(result.rating);

const markdown = generateMarkdown(result);

const evidence = collectEvidence(result);
const assessment = runAssessmentLLM(result, evidence, "your-llm-command");
const judgedMarkdown = generateAssessmentMarkdown(
  result,
  assessment,
  evidence,
);
```

## Development

```bash
npm install
npm run lint
npm test
npm run smoke
npm run check
```

## Release

This repo is set up to publish `ares-scan` from GitHub Actions.

Typical release flow:

```bash
npm run check
npm version patch --no-git-tag-version
git push origin main
```

The publish workflow on `main` will:

- run lint, tests, and smoke checks
- create a git tag and GitHub release
- publish the new npm version if that version is not already on npm

## License

MIT
