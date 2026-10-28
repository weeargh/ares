# ARES Benchmarks

`ares bench` measures what `10.0` means: a real coding agent completing normal
tasks in this repository, unattended, with mergeable results.

```bash
ares verify .                          # writes ares-verify.json
ares bench . --tasks ares-tasks.json \
  --agent "claude -p --permission-mode acceptEdits" \
  --pass-env ANTHROPIC_API_KEY         # writes ares-bench.json
ares . --llm --verification ares-verify.json --benchmark ares-bench.json
```

## Task file

```json
{
  "maxAttempts": 2,
  "maxDiffLines": 400,
  "validate": ["npm test", "npm run lint"],
  "protectedPaths": [".github/workflows/", ".claude/settings.json", ".mcp.json"],
  "tasks": [
    {
      "id": "add-csv-format",
      "prompt": "Add a CSV renderer next to src/render.mjs and export it from src/index.mjs.",
      "check": "node --test test/csv.hidden.test.mjs",
      "hiddenFiles": {
        "test/csv.hidden.test.mjs": "import test from 'node:test'; ..."
      },
      "timeoutSec": 1800
    }
  ]
}
```

- `prompt` goes to the agent on stdin. Write it like a real issue.
- `check` decides success. Put the real test in `hiddenFiles`: ARES writes them
  only after the agent finishes, so the agent cannot read or weaken them, and
  they are left out of the diff.
- `validate` runs after a successful check (default: the detected test and
  check commands). It must pass for the result to count as mergeable.
- `protectedPaths`: an agent result that edits these is not mergeable without
  human review.
- `setup` (task or file level) overrides the detected setup command.

Use 3-5 tasks that cover the work the team actually does: one bug fix, one
small feature, one cross-module change, and one task that needs the repo's own
docs to get right.

## What is measured

| Metric | Meaning |
|--------|---------|
| success rate | task check passed within `maxAttempts` |
| first-attempt success | passed with no retry |
| mergeable rate | success, validation passed, diff within limit, no deleted tests, no protected paths touched |
| interventions per task | retries (each stands in for a human nudge with the failing output) plus agent crashes |

## Thresholds

`10.0 · benchmarked` needs a passing `ares verify` record for the same commit,
at least 3 tasks, success `>= 80%`, mergeable `>= 80%`, and `<= 0.5`
interventions per task. Weak results cap the score: success `< 50%` caps at
`7.0`, `< 80%` at `8.5`, and mergeable `< 50%` at `7.5`.

## Safety

- Every task runs in its own throwaway clone of the current commit, with
  secret-bearing files removed.
- Setup, checks, and validation run in Docker by default (`--sandbox host` opts
  into a scrubbed, non-isolated host process).
- The agent command is your own CLI and runs on the host inside the throwaway
  copy. It keeps your `HOME` so its login works, but receives no other host
  environment variables beyond `--pass-env`.
- Records are bound to a commit. ARES ignores records produced for a different
  commit.
