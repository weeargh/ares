import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { runBenchmark } from "../src/bench.mjs";
import { finalizeAssessment } from "../src/gates.mjs";
import { evaluateRuntimeEvidence } from "../src/runtime-evidence.mjs";
import { createThrowawayCopy, redact } from "../src/sandbox.mjs";
import { aggregateAssessments } from "../src/stability.mjs";

const COMMIT = "a".repeat(40);

function verification(summary, commit = COMMIT) {
  return {
    schemaVersion: 1,
    kind: "ares-verification",
    commit,
    summary: {
      setupFound: true,
      setupPassed: true,
      testFound: true,
      testsPassed: true,
      flaky: false,
      hermetic: true,
      passed: true,
      ...summary,
    },
  };
}

function benchmark(summary, commit = COMMIT) {
  return {
    schemaVersion: 1,
    kind: "ares-benchmark",
    commit,
    summary: {
      tasks: 4,
      successRate: 1,
      mergeableRate: 1,
      meanInterventions: 0,
      ...summary,
    },
  };
}

test("runtime evidence levels follow verification and benchmark results", () => {
  assert.equal(evaluateRuntimeEvidence({ commit: COMMIT }).level, "static");
  assert.equal(
    evaluateRuntimeEvidence({ commit: COMMIT, verification: verification() })
      .level,
    "verified",
  );
  assert.equal(
    evaluateRuntimeEvidence({
      commit: COMMIT,
      verification: verification(),
      benchmark: benchmark(),
    }).level,
    "benchmarked",
  );

  const benchOnly = evaluateRuntimeEvidence({
    commit: COMMIT,
    benchmark: benchmark(),
  });
  assert.equal(benchOnly.level, "static");
  assert.match(benchOnly.notes.join("\n"), /requires a passing verification/);
});

test("failed or stale runtime records cap or are ignored", () => {
  const setupFailed = evaluateRuntimeEvidence({
    commit: COMMIT,
    verification: verification({ setupPassed: false, passed: false }),
  });
  assert.equal(setupFailed.level, "static");
  assert.equal(setupFailed.caps[0].cap, 5.5);

  const flaky = evaluateRuntimeEvidence({
    commit: COMMIT,
    verification: verification({
      testsPassed: false,
      flaky: true,
      passed: false,
    }),
  });
  assert.equal(flaky.caps[0].cap, 7.5);

  const stale = evaluateRuntimeEvidence({
    commit: COMMIT,
    verification: verification({}, "b".repeat(40)),
  });
  assert.equal(stale.level, "static");
  assert.match(stale.notes.join("\n"), /produced for commit/);

  const weakBench = evaluateRuntimeEvidence({
    commit: COMMIT,
    verification: verification(),
    benchmark: benchmark({ successRate: 0.4, mergeableRate: 0.4 }),
  });
  assert.equal(weakBench.level, "verified");
  assert.deepEqual(
    weakBench.caps.map((cap) => cap.cap),
    [7, 7.5],
  );
});

const CODES = [
  "MRC",
  "NAV",
  "TSC",
  "TEST",
  "ENV",
  "MOD",
  "CON",
  "ERR",
  "CICD",
  "AGT",
  "SEC",
];
const observed = [
  { path: "README.md", claim: "a", evidenceType: "observed" },
  { path: "test/a.test.mjs", claim: "b", evidenceType: "observed" },
];
const scanResult = {
  categories: CODES.map((code) => ({ code, category: code, weight: 1 })),
};
const evidence = {
  sizeClass: "small",
  inventory: { source: 4, test: 1 },
  capabilities: {
    testPath: true,
    runPath: true,
    ci: true,
    agentGuidance: true,
  },
  coverage: { inspected: { source: 2, test: 1 }, minimumMet: true },
  excerpts: [
    { path: "README.md", lines: 10 },
    { path: "test/a.test.mjs", lines: 10 },
  ],
};

function judgment(score, overrides = {}) {
  return {
    overallScore: score,
    confidence: "High",
    taskCeiling: "autonomous",
    summary: "s",
    categories: CODES.map((code) => ({
      code,
      score: overrides[code] ?? score,
      rationale: "r",
      evidence: observed,
    })),
  };
}

test("evidence level sets the ceiling and labels the score", () => {
  const staticResult = finalizeAssessment(judgment(10), scanResult, evidence);
  assert.equal(staticResult.overallScore, 8.5);
  assert.equal(staticResult.scoreLabel, "8.5 · static");
  assert.equal(staticResult.preCeilingScore, 10);

  const verified = finalizeAssessment(judgment(10), scanResult, evidence, {
    commit: COMMIT,
    verification: verification(),
  });
  assert.equal(verified.overallScore, 9.5);
  assert.equal(verified.evidenceLevel, "verified");
  assert.equal(verified.taskCeiling, "operational");

  const benchmarked = finalizeAssessment(judgment(10), scanResult, evidence, {
    commit: COMMIT,
    verification: verification(),
    benchmark: benchmark(),
  });
  assert.equal(benchmarked.overallScore, 10);
  assert.equal(benchmarked.taskCeiling, "autonomous");
});

test("9.0+ needs strength in every category, including SEC", () => {
  const weakSec = finalizeAssessment(
    judgment(9.5, { SEC: 7.5 }),
    scanResult,
    evidence,
    { commit: COMMIT, verification: verification() },
  );
  assert.equal(weakSec.overallScore, 8.5);
  assert.match(weakSec.appliedCaps.join("\n"), /SEC at 8\.0\+/);
});

function finalized(score, confidence = "High") {
  return {
    ...finalizeAssessment(judgment(score), scanResult, evidence),
    confidence,
  };
}

test("aggregateAssessments reports spread and penalizes disagreement", () => {
  const stable = aggregateAssessments([
    finalized(7),
    finalized(7.5),
    finalized(7),
  ]);
  assert.equal(stable.overallScore, 7);
  assert.equal(stable.confidence, "High");
  assert.equal(stable.stability.runs, 3);
  assert.equal(stable.stability.overallSpread, 0.5);

  const wobbly = aggregateAssessments([finalized(6.5), finalized(7.5)]);
  assert.equal(wobbly.overallScore, 7);
  assert.equal(wobbly.confidence, "Medium");

  const split = aggregateAssessments([
    finalized(5),
    finalized(7.5),
    finalized(8),
  ]);
  assert.equal(split.overallScore, 5);
  assert.equal(split.confidence, "Low");
  assert.match(split.appliedCaps.join("\n"), /lowest run score/);
});

function makeGitRepo(files) {
  const repoPath = mkdtempSync(join(tmpdir(), "ares-runtime-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repoPath, path)), { recursive: true });
    writeFileSync(join(repoPath, path), content);
  }
  const git = (...args) =>
    execFileSync("git", args, { cwd: repoPath, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git(
    "-c",
    "user.email=t@example.com",
    "-c",
    "user.name=t",
    "commit",
    "-qm",
    "init",
  );
  return {
    repoPath,
    cleanup: () => rmSync(repoPath, { recursive: true, force: true }),
  };
}

test("throwaway copies drop secret files and redact output", () => {
  const repo = makeGitRepo({
    "README.md": "# r\n",
    ".env": "TOKEN=live\n",
    ".env.example": "TOKEN=\n",
  });
  const copy = createThrowawayCopy(repo.repoPath, "ares-test");
  try {
    assert.equal(existsSync(join(copy.workdir, ".env")), false);
    assert.equal(existsSync(join(copy.workdir, ".env.example")), true);
    assert.equal(existsSync(join(copy.workdir, "README.md")), true);
    assert.ok(copy.commit);
  } finally {
    copy.cleanup();
    repo.cleanup();
  }
  assert.equal(
    redact("key ghp_abcdefghijklmnopqrstuvwxyz123456 api_key=hunter2"),
    "key [REDACTED] api_key=[REDACTED]",
  );
});

test("runBenchmark measures success, mergeability, and protected paths", () => {
  const repo = makeGitRepo({
    "README.md": "# r\n",
    ".github/workflows/ci.yml": "on: [push]\n",
  });
  const agentDir = mkdtempSync(join(tmpdir(), "ares-agent-"));
  const agent = join(agentDir, "agent.sh");
  writeFileSync(
    agent,
    '#!/bin/sh\nprompt=$(cat)\ncase "$prompt" in\n  *CI*) echo "# x" >> .github/workflows/ci.yml ;;\n  *) echo done > out.txt ;;\nesac\n',
  );
  chmodSync(agent, 0o755);
  try {
    const record = runBenchmark(
      repo.repoPath,
      {
        validate: ["true"],
        tasks: [
          { id: "write", prompt: "Write out.txt", check: "test -f out.txt" },
          { id: "never", prompt: "Impossible", check: "false" },
          { id: "ci", prompt: "Edit CI", check: "true" },
        ],
      },
      { agent, sandbox: "host", maxAttempts: 2 },
    );
    const byId = Object.fromEntries(
      record.tasks.map((task) => [task.id, task]),
    );
    assert.equal(byId.write.success, true);
    assert.equal(byId.write.mergeable, true);
    assert.equal(byId.never.success, false);
    assert.equal(byId.never.attempts, 2);
    assert.equal(byId.never.interventions, 1);
    assert.equal(byId.ci.mergeable, false);
    assert.match(byId.ci.mergeBlockers.join(), /protected paths/);
    assert.equal(record.summary.successRate, 0.67);
    assert.equal(record.summary.mergeableRate, 0.33);
  } finally {
    repo.cleanup();
    rmSync(agentDir, { recursive: true, force: true });
  }
});
