import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runBenchmark, validateTaskFile } from "./bench.mjs";
import { verifyRepository } from "./verify.mjs";

// `ares verify` and `ares bench`: the only ARES commands that execute
// repository code. Both run in throwaway copies and say so loudly.

const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";

export function runVerifyCommand(args) {
  const options = parseCommon(args);
  const out = option(args, "--out") || "ares-verify.json";
  warnExecution(options, "verify");
  const record = verifyRepository(options.repoPath, {
    sandbox: options.sandbox,
    image: option(args, "--image"),
    setup: option(args, "--setup"),
    test: option(args, "--test"),
    checks: options.checks,
    passEnv: options.passEnv,
    timeoutMs: options.timeoutMs,
    onStep: (name, command) =>
      console.log(`${DIM}  [${name}] ${command}${RESET}`),
  });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  const summary = record.summary;
  const color = summary.passed ? GREEN : RED;
  console.log(
    `\n${color}  Verification ${summary.passed ? "passed" : "failed"}${RESET}  setup=${fmt(summary.setupPassed)} tests=${fmt(summary.testsPassed)} flaky=${fmt(summary.flaky)} offline=${fmt(summary.hermetic)}`,
  );
  console.log(`${GREEN}  ✓ Saved ${out}${RESET}`);
  console.log(
    `${DIM}  Use it with: ares . --llm --verification ${out}${RESET}\n`,
  );
  return summary.passed ? 0 : 2;
}

export function runBenchCommand(args) {
  const options = parseCommon(args);
  const tasksPath = option(args, "--tasks");
  const agent = option(args, "--agent") || process.env.ARES_AGENT_COMMAND;
  const out = option(args, "--out") || "ares-bench.json";
  if (!tasksPath || !existsSync(tasksPath)) {
    throw new Error("ares bench needs --tasks <file> (see docs/benchmark.md)");
  }
  if (!agent) {
    throw new Error("ares bench needs --agent <command> or ARES_AGENT_COMMAND");
  }
  const spec = validateTaskFile(JSON.parse(readFileSync(tasksPath, "utf8")));
  warnExecution(options, "bench");
  console.log(
    `${YELLOW}  The agent command runs on this machine inside each throwaway copy, with your HOME but no other environment beyond --pass-env.${RESET}`,
  );
  const record = runBenchmark(options.repoPath, spec, {
    agent,
    agentLabel: option(args, "--agent-label") || agent.split(/\s+/)[0],
    sandbox: options.sandbox,
    image: option(args, "--image"),
    passEnv: options.passEnv,
    maxAttempts: option(args, "--max-attempts"),
    onTask: (id) => console.log(`${DIM}  [task] ${id}${RESET}`),
  });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  const summary = record.summary;
  console.log(
    `\n  Tasks ${summary.tasks}  success ${pct(summary.successRate)}  mergeable ${pct(summary.mergeableRate)}  interventions/task ${summary.meanInterventions}`,
  );
  console.log(`${GREEN}  ✓ Saved ${out}${RESET}`);
  console.log(
    `${DIM}  Use it with: ares . --llm --verification ares-verify.json --benchmark ${out}${RESET}\n`,
  );
  return 0;
}

export function readRuntimeRecord(path, label) {
  if (!path) return null;
  if (!existsSync(path)) throw new Error(`${label} file not found: ${path}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseCommon(args) {
  const valueFlags = new Set([
    "--out",
    "--sandbox",
    "--image",
    "--setup",
    "--test",
    "--check",
    "--pass-env",
    "--timeout",
    "--tasks",
    "--agent",
    "--agent-label",
    "--max-attempts",
  ]);
  let repoArg = null;
  for (let index = 0; index < args.length; index++) {
    if (valueFlags.has(args[index])) {
      index++;
      continue;
    }
    if (!args[index].startsWith("-")) {
      repoArg = args[index];
      break;
    }
  }
  const repoPath = resolve(repoArg || ".");
  if (!existsSync(repoPath))
    throw new Error(`Path "${repoPath}" does not exist`);
  return {
    repoPath,
    sandbox: option(args, "--sandbox"),
    checks: options(args, "--check"),
    passEnv: options(args, "--pass-env").flatMap((value) => value.split(",")),
    timeoutMs: (Number(option(args, "--timeout")) || 600) * 1000,
  };
}

function warnExecution(options, name) {
  const where =
    options.sandbox === "host"
      ? "a scrubbed host process (NOT isolated)"
      : "a Docker container";
  console.log(
    `\n${YELLOW}  ares ${name} executes repository code from a throwaway copy of ${options.repoPath} in ${where}. Secret-bearing files are removed from the copy and host environment variables are not passed.${RESET}\n`,
  );
}

function option(args, flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function options(args, flag) {
  return args.flatMap((arg, index) =>
    arg === flag && args[index + 1] ? [args[index + 1]] : [],
  );
}

function fmt(value) {
  return value === null || value === undefined ? "n/a" : String(value);
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}
