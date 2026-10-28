#!/usr/bin/env node

// Calibration harness. Scores the offline archetypes and, with --repos, the
// pinned real repositories in calibration/reference-repos.json, then checks
// every result against its expected band. Set ARES_LLM_COMMAND to also check
// LLM-judged bands (llmOverall) for real repositories.
//
//   node scripts/calibrate.mjs            archetypes only (offline)
//   node scripts/calibrate.mjs --repos    plus real repositories (network)

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ARCHETYPES, RELATIONS } from "../calibration/archetypes.mjs";
import { collectEvidence } from "../src/evidence.mjs";
import { runAssessmentLLM } from "../src/llm.mjs";
import { scan } from "../src/scanner.mjs";

export function scoreArchetypes() {
  return ARCHETYPES.map((archetype) => {
    const dir = mkdtempSync(join(tmpdir(), `ares-calib-${archetype.name}-`));
    try {
      for (const [path, content] of Object.entries(archetype.files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
      }
      return {
        name: archetype.name,
        expected: archetype.expected,
        ...summarize(scan(dir)),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

export function checkBands(results) {
  const failures = [];
  for (const result of results) {
    const { overall, categories = {}, llmOverall } = result.expected || {};
    if (overall)
      check(result.name, "overall", result.overall, overall, failures);
    for (const [code, band] of Object.entries(categories)) {
      check(result.name, code, result.categories[code], band, failures);
    }
    if (llmOverall && result.llmOverall !== undefined) {
      check(result.name, "llmOverall", result.llmOverall, llmOverall, failures);
    }
  }
  const byName = Object.fromEntries(
    results.map((result) => [result.name, result]),
  );
  for (const [left, metric, , right] of RELATIONS) {
    if (!byName[left] || !byName[right]) continue;
    const value = (result) =>
      metric === "overall" ? result.overall : result.categories[metric];
    if (!(value(byName[left]) > value(byName[right]))) {
      failures.push(
        `${left}.${metric} (${value(byName[left])}) should exceed ${right}.${metric} (${value(byName[right])})`,
      );
    }
  }
  return failures;
}

function scoreRealRepos() {
  const manifest = JSON.parse(
    readFileSync(
      new URL("../calibration/reference-repos.json", import.meta.url),
      "utf8",
    ),
  );
  return manifest.repos.map((repo) => {
    const dir = mkdtempSync(join(tmpdir(), "ares-calib-repo-"));
    try {
      const git = (...args) =>
        execFileSync("git", args, { cwd: dir, stdio: "ignore" });
      git("init", "-q");
      git("remote", "add", "origin", repo.url);
      git("fetch", "-q", "--depth", "1", "origin", repo.commit);
      git("checkout", "-q", "FETCH_HEAD");
      const result = scan(dir);
      const summary = {
        name: repo.name,
        expected: repo.expected,
        ...summarize(result),
      };
      if (process.env.ARES_LLM_COMMAND && repo.expected?.llmOverall) {
        const evidence = collectEvidence(result);
        summary.llmOverall = runAssessmentLLM(
          result,
          evidence,
          process.env.ARES_LLM_COMMAND,
          {
            runs: Number(process.env.ARES_CALIBRATION_RUNS) || 2,
          },
        ).overallScore;
      }
      return summary;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

function summarize(result) {
  return {
    overall: result.overallScore,
    categories: Object.fromEntries(
      result.categories.map((category) => [category.code, category.score]),
    ),
  };
}

function check(name, metric, value, [min, max], failures) {
  if (typeof value !== "number" || value < min || value > max) {
    failures.push(`${name}.${metric} = ${value}, expected ${min}-${max}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = [
    ...scoreArchetypes(),
    ...(process.argv.includes("--repos") ? scoreRealRepos() : []),
  ];
  for (const result of results) {
    const cats = Object.entries(result.categories)
      .map(([code, score]) => `${code}=${score}`)
      .join(" ");
    const llm =
      result.llmOverall === undefined ? "" : ` llm=${result.llmOverall}`;
    console.log(
      `${result.name.padEnd(28)} ${String(result.overall).padStart(4)}${llm}  ${cats}`,
    );
  }
  const failures = checkBands(results);
  if (failures.length > 0) {
    console.error(`\n${failures.length} calibration failure(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log("\nAll calibration bands hold.");
}
