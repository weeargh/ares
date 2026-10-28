import { MIN_BENCHMARK_TASKS } from "./bench.mjs";

// Turns verification and benchmark records into an evidence level plus the
// caps that real execution results justify. Records must match the commit
// being assessed; stale or foreign records are ignored, never trusted.

export const BENCHMARK_THRESHOLDS = {
  successRate: 0.8,
  mergeableRate: 0.8,
  meanInterventions: 0.5,
};

export function evaluateRuntimeEvidence({ verification, benchmark, commit }) {
  const notes = [];
  const caps = [];
  let level = "static";

  const verificationUsable = usable(
    verification,
    "ares-verification",
    commit,
    notes,
  );
  if (verificationUsable) {
    const summary = verification.summary;
    if (summary.setupFound && summary.setupPassed === false) {
      caps.push({
        cap: 5.5,
        reason:
          "Verified run: the repository setup command failed in a clean sandbox.",
      });
    } else if (!summary.testFound) {
      caps.push({
        cap: 6.5,
        reason:
          "Verified run: no test command could be discovered or supplied.",
      });
    } else if (!summary.testsPassed && !summary.flaky) {
      caps.push({
        cap: 6.5,
        reason: "Verified run: the test suite failed from a clean checkout.",
      });
    } else if (summary.flaky) {
      caps.push({
        cap: 7.5,
        reason: "Verified run: repeated test runs disagreed (flaky suite).",
      });
    }
    if (summary.passed) {
      level = "verified";
      if (summary.hermetic === false) {
        notes.push(
          "Tests passed online but failed with the network disabled; parallel and sandboxed agents will hit this.",
        );
      }
    }
  }

  const benchmarkUsable = usable(benchmark, "ares-benchmark", commit, notes);
  if (benchmarkUsable) {
    const summary = benchmark.summary;
    if (summary.successRate < 0.5) {
      caps.push({
        cap: 7,
        reason: `Benchmark: agents completed only ${pct(summary.successRate)} of seeded tasks.`,
      });
    } else if (summary.successRate < BENCHMARK_THRESHOLDS.successRate) {
      caps.push({
        cap: 8.5,
        reason: `Benchmark: task success ${pct(summary.successRate)} is below ${pct(BENCHMARK_THRESHOLDS.successRate)}.`,
      });
    }
    if (summary.mergeableRate < 0.5) {
      caps.push({
        cap: 7.5,
        reason: `Benchmark: only ${pct(summary.mergeableRate)} of agent results were mergeable.`,
      });
    }
    const meetsBar =
      summary.tasks >= MIN_BENCHMARK_TASKS &&
      summary.successRate >= BENCHMARK_THRESHOLDS.successRate &&
      summary.mergeableRate >= BENCHMARK_THRESHOLDS.mergeableRate &&
      summary.meanInterventions <= BENCHMARK_THRESHOLDS.meanInterventions;
    if (level === "verified" && meetsBar) {
      level = "benchmarked";
    } else if (meetsBar) {
      notes.push(
        "Benchmark met the bar, but benchmarked level also requires a passing verification run.",
      );
    } else if (summary.tasks < MIN_BENCHMARK_TASKS) {
      notes.push(
        `Benchmark has ${summary.tasks} task(s); at least ${MIN_BENCHMARK_TASKS} are required.`,
      );
    }
  }

  return { level, caps, notes };
}

function usable(record, kind, commit, notes) {
  if (!record) return false;
  if (record.kind !== kind || record.schemaVersion !== 1 || !record.summary) {
    notes.push(`Ignored ${kind} record: unrecognized format.`);
    return false;
  }
  if (commit && record.commit !== commit) {
    notes.push(
      `Ignored ${kind} record: it was produced for commit ${String(record.commit).slice(0, 12)}, not ${commit.slice(0, 12)}.`,
    );
    return false;
  }
  return true;
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}
