import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createThrowawayCopy,
  redact,
  resolveSandbox,
  runInSandbox,
  scrubbedEnv,
} from "./sandbox.mjs";
import { getCurrentVersion } from "./update.mjs";
import { classifyFile } from "./utils.mjs";
import { detectVerificationPlan } from "./verify.mjs";

// Benchmarked mode: run seeded tasks with a real coding agent, each in its own
// throwaway copy, and measure success, mergeability, and interventions.

export const MIN_BENCHMARK_TASKS = 3;

const DEFAULT_PROTECTED_PATHS = [
  ".github/workflows/",
  ".claude/settings.json",
  ".mcp.json",
];

export function validateTaskFile(spec) {
  if (!spec || !Array.isArray(spec.tasks) || spec.tasks.length === 0) {
    throw new Error("Benchmark file must contain a non-empty tasks array");
  }
  const ids = new Set();
  for (const task of spec.tasks) {
    if (!task.id || !task.prompt || !task.check) {
      throw new Error("Every benchmark task needs id, prompt, and check");
    }
    if (ids.has(task.id)) throw new Error(`Duplicate task id ${task.id}`);
    ids.add(task.id);
  }
  return spec;
}

/**
 * options: { agent, sandbox, image, passEnv, maxAttempts, onTask }
 */
export function runBenchmark(repoPath, spec, options = {}) {
  validateTaskFile(spec);
  if (!options.agent) throw new Error("Benchmark needs an --agent command");
  const sandbox = resolveSandbox(options.sandbox);
  const maxAttempts = Math.max(
    1,
    Number(options.maxAttempts ?? spec.maxAttempts) || 2,
  );
  const startedAt = new Date().toISOString();
  const results = spec.tasks.map((task) => {
    options.onTask?.(task.id);
    return runTask(repoPath, task, spec, { ...options, sandbox, maxAttempts });
  });
  const count = results.length;
  const rate = (predicate) =>
    count === 0 ? 0 : results.filter(predicate).length / count;

  return {
    schemaVersion: 1,
    kind: "ares-benchmark",
    aresVersion: getCurrentVersion(),
    commit: results[0]?.commit ?? null,
    agent: options.agentLabel || "custom",
    sandbox,
    startedAt,
    finishedAt: new Date().toISOString(),
    tasks: results,
    summary: {
      tasks: count,
      successRate: round(rate((task) => task.success)),
      firstAttemptSuccessRate: round(
        rate((task) => task.success && task.attempts === 1),
      ),
      mergeableRate: round(rate((task) => task.mergeable)),
      meanInterventions: round(
        results.reduce((sum, task) => sum + task.interventions, 0) /
          Math.max(1, count),
      ),
    },
  };
}

function runTask(repoPath, task, spec, options) {
  const copy = createThrowawayCopy(repoPath, `ares-bench-${task.id}`);
  try {
    const detected = detectVerificationPlan(copy);
    const runOptions = {
      sandbox: options.sandbox,
      image: options.image,
      passEnv: options.passEnv || [],
      timeoutMs: (task.timeoutSec || spec.timeoutSec || 1800) * 1000,
    };
    const setupCommand = task.setup ?? spec.setup ?? detected.setup;
    const setup = setupCommand
      ? runInSandbox(copy, setupCommand, runOptions)
      : null;
    if (setup && !setup.ok) {
      return failedTask(task, copy, "setup failed", setup);
    }

    let attempts = 0;
    let agentFailures = 0;
    let check = null;
    let prompt = task.prompt;
    while (attempts < options.maxAttempts) {
      attempts++;
      const agentRun = runAgent(copy, options.agent, prompt, runOptions);
      if (!agentRun.ok) agentFailures++;
      writeHiddenFiles(copy, task.hiddenFiles);
      check = runInSandbox(copy, task.check, runOptions);
      if (check.ok) break;
      prompt = [
        task.prompt,
        "",
        "Your previous attempt did not pass the task check. Check output:",
        check.outputTail,
        "",
        "Fix the problem.",
      ].join("\n");
    }

    const diff = summarizeDiff(copy, Object.keys(task.hiddenFiles || {}));
    const protectedPaths = spec.protectedPaths || DEFAULT_PROTECTED_PATHS;
    const touchedProtected = diff.files.filter((file) =>
      protectedPaths.some((prefix) => file.startsWith(prefix)),
    );
    const validateCommands = spec.validate?.length
      ? spec.validate
      : [detected.test, ...detected.checks].filter(Boolean);
    const validation = check.ok
      ? validateCommands.map((command) =>
          runInSandbox(copy, command, runOptions),
        )
      : [];
    const maxDiffLines = task.maxDiffLines || spec.maxDiffLines || 400;
    const mergeBlockers = [
      !check.ok && "task check failed",
      validation.some((run) => !run.ok) && "repository validation failed",
      diff.lines > maxDiffLines && `diff ${diff.lines} lines > ${maxDiffLines}`,
      diff.deletedTests.length > 0 &&
        `deleted tests: ${diff.deletedTests.join(", ")}`,
      touchedProtected.length > 0 &&
        `touched protected paths: ${touchedProtected.join(", ")}`,
    ].filter(Boolean);

    return {
      id: task.id,
      commit: copy.commit,
      success: check.ok,
      mergeable: mergeBlockers.length === 0,
      mergeBlockers,
      attempts,
      // Each retry stands in for a human nudge; agent crashes count too.
      interventions: attempts - 1 + agentFailures,
      diffLines: diff.lines,
      filesChanged: diff.files.length,
      check: { exitCode: check.exitCode, outputTail: check.outputTail },
      validation: validation.map(({ command, ok }) => ({ command, ok })),
    };
  } finally {
    copy.cleanup();
  }
}

function runAgent(copy, agent, prompt, runOptions) {
  // The agent is the user's own trusted CLI. It keeps the real HOME so its
  // login works, but gets no other host environment beyond --pass-env.
  const env = {
    ...scrubbedEnv(process.env.HOME || copy.home, runOptions.passEnv),
  };
  const run = spawnSync(agent, {
    shell: true,
    cwd: copy.workdir,
    input: prompt,
    encoding: "utf-8",
    timeout: runOptions.timeoutMs,
    maxBuffer: 50 * 1024 * 1024,
    env,
  });
  return {
    ok: run.status === 0,
    exitCode: run.status,
    outputTail: redact(`${run.stdout || ""}${run.stderr || ""}`.slice(-4000)),
  };
}

function writeHiddenFiles(copy, hiddenFiles) {
  for (const [path, content] of Object.entries(hiddenFiles || {})) {
    if (path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error(`Hidden file path must stay inside the repo: ${path}`);
    }
    const full = join(copy.workdir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function summarizeDiff(copy, hiddenPaths) {
  const hidden = new Set(hiddenPaths);
  const git = (...args) =>
    execFileSync("git", args, { cwd: copy.workdir, encoding: "utf-8" });
  try {
    git("add", "-A");
    // Hidden check files are ARES's, not the agent's; keep them out of the diff.
    const numstat = git("diff", "--cached", "--numstat", "HEAD")
      .split("\n")
      .filter(Boolean)
      .filter((line) => !hidden.has(line.split("\t")[2]));
    const status = git("diff", "--cached", "--name-status", "HEAD")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t"))
      .filter(([, file]) => !hidden.has(file));
    return {
      lines: numstat.reduce((sum, line) => {
        const [added, removed] = line.split("\t");
        return sum + (Number(added) || 0) + (Number(removed) || 0);
      }, 0),
      files: status.map(([, file]) => file),
      deletedTests: status
        .filter(([kind, file]) => kind === "D" && classifyFile(file) === "test")
        .map(([, file]) => file),
    };
  } catch {
    return { lines: 0, files: [], deletedTests: [] };
  }
}

function failedTask(task, copy, reason, step) {
  return {
    id: task.id,
    commit: copy.commit,
    success: false,
    mergeable: false,
    mergeBlockers: [reason],
    attempts: 0,
    interventions: 1,
    diffLines: 0,
    filesChanged: 0,
    check: { exitCode: step.exitCode, outputTail: step.outputTail },
    validation: [],
  };
}

function round(value) {
  return Math.round(value * 100) / 100;
}
