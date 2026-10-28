import {
  createThrowawayCopy,
  pathExists,
  resolveSandbox,
  runInSandbox,
} from "./sandbox.mjs";
import { getCurrentVersion } from "./update.mjs";
import { readJSON } from "./utils.mjs";

// Verified mode: run setup and validation in a throwaway copy and record what
// actually happened. A passing record lifts the overall ceiling to 9.5.

const IMAGES = {
  node: "node:22-bookworm",
  python: "python:3.12-bookworm",
  go: "golang:1.23-bookworm",
  rust: "rust:1-bookworm",
  generic: "buildpack-deps:bookworm",
};

export function detectVerificationPlan(copy) {
  const has = (file) => pathExists(copy, file);
  const pkg = has("package.json")
    ? readJSON(copy.workdir, "package.json")
    : null;
  const scripts = pkg?.scripts || {};

  if (pkg) {
    const setup = has("pnpm-lock.yaml")
      ? "corepack enable && pnpm install --frozen-lockfile"
      : has("yarn.lock")
        ? "corepack enable && yarn install --immutable"
        : has("package-lock.json")
          ? "npm ci"
          : "npm install";
    const run = has("pnpm-lock.yaml")
      ? "pnpm run"
      : has("yarn.lock")
        ? "yarn run"
        : "npm run";
    return {
      ecosystem: "node",
      setup,
      test: scripts.test ? `${run} test` : null,
      checks: ["lint", "typecheck", "build"]
        .filter((name) => scripts[name])
        .map((name) => `${run} ${name}`),
    };
  }
  if (has("pyproject.toml") || has("requirements.txt")) {
    const uv = has("uv.lock");
    return {
      ecosystem: "python",
      setup: uv
        ? "pip install -q uv && uv sync --frozen"
        : has("requirements.txt")
          ? "pip install -q -r requirements.txt"
          : "pip install -q -e '.[dev]' || pip install -q -e .",
      test: uv ? "uv run pytest -q" : "python -m pytest -q",
      checks: [],
    };
  }
  if (has("go.mod")) {
    return {
      ecosystem: "go",
      setup: "go mod download",
      test: "go test ./...",
      checks: ["go vet ./..."],
    };
  }
  if (has("Cargo.toml")) {
    return {
      ecosystem: "rust",
      setup: "cargo fetch",
      test: "cargo test --offline",
      checks: [],
    };
  }
  return { ecosystem: "generic", setup: null, test: null, checks: [] };
}

/**
 * options: { sandbox, image, setup, test, checks, timeoutMs, passEnv,
 *            testRuns, onStep }
 */
export function verifyRepository(repoPath, options = {}) {
  const sandbox = resolveSandbox(options.sandbox);
  const copy = createThrowawayCopy(repoPath, "ares-verify");
  const startedAt = new Date().toISOString();
  try {
    const detected = detectVerificationPlan(copy);
    const plan = {
      ecosystem: detected.ecosystem,
      setup: options.setup ?? detected.setup,
      test: options.test ?? detected.test,
      checks: options.checks?.length ? options.checks : detected.checks,
    };
    const runOptions = {
      sandbox,
      image: options.image || IMAGES[plan.ecosystem],
      timeoutMs: options.timeoutMs,
      passEnv: options.passEnv || [],
    };
    const steps = [];
    const step = (name, command, extra = {}) => {
      options.onStep?.(name, command);
      const result = {
        name,
        ...runInSandbox(copy, command, { ...runOptions, ...extra }),
      };
      steps.push(result);
      return result;
    };

    const setup = plan.setup ? step("setup", plan.setup) : null;
    const setupOk = setup ? setup.ok : true;
    const testRuns = [];
    if (setupOk && plan.test) {
      // Repeat online runs to expose flakiness, then one offline run in docker
      // to test hermeticity.
      const count = Math.max(2, Number(options.testRuns) || 2);
      for (let index = 0; index < count; index++) {
        testRuns.push(step(`test-${index + 1}`, plan.test));
      }
      if (sandbox === "docker") {
        testRuns.push(step("test-offline", plan.test, { network: false }));
      }
    }
    const checks = setupOk
      ? plan.checks.map((command) => step("check", command))
      : [];

    const onlineRuns = testRuns.filter((run) => run.network);
    const offlineRun = testRuns.find((run) => !run.network);
    const testsPassed =
      onlineRuns.length > 0 && onlineRuns.every((run) => run.ok);
    const flaky =
      onlineRuns.some((run) => run.ok) && onlineRuns.some((run) => !run.ok);

    return {
      schemaVersion: 1,
      kind: "ares-verification",
      aresVersion: getCurrentVersion(),
      commit: copy.commit,
      sandbox,
      image: sandbox === "docker" ? runOptions.image : null,
      startedAt,
      finishedAt: new Date().toISOString(),
      plan,
      steps,
      summary: {
        setupFound: Boolean(plan.setup),
        setupPassed: setup ? setup.ok : null,
        testFound: Boolean(plan.test),
        testsPassed,
        flaky,
        hermetic: offlineRun ? offlineRun.ok : null,
        checksPassed: checks.every((check) => check.ok),
        testDurationMs: onlineRuns[0]?.durationMs ?? null,
        passed: setupOk && Boolean(plan.test) && testsPassed && !flaky,
      },
    };
  } finally {
    copy.cleanup();
  }
}
