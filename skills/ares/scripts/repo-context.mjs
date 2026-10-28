#!/usr/bin/env node

import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { inspectAgentSurface } from "./agent-surface.mjs";

const SOURCE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cs",
  ".dart",
  ".ex",
  ".exs",
  ".go",
  ".hs",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".kts",
  ".lua",
  ".mjs",
  ".php",
  ".py",
  ".rb",
  ".rs",
  ".scala",
  ".svelte",
  ".swift",
  ".ts",
  ".tsx",
  ".vue",
]);

const TEST_PATTERNS = [
  /\.test\.[a-z]+$/,
  /\.spec\.[a-z]+$/,
  /_test\.[a-z]+$/,
  /^tests?\//,
  /\/__tests__\//,
  /\/tests?\//,
];

const DOC_PATTERNS = [
  /^readme/i,
  /^contributing/i,
  /^changelog/i,
  /^docs?\//i,
  /^documentation\//i,
  /\.md$/i,
  /\.mdx$/i,
  /\.rst$/i,
  /^adr\//i,
  /^adrs?\//i,
];

const CONFIG_PATTERNS = [
  /^\./,
  /config\./i,
  /\.config\./i,
  /\.json$/i,
  /\.ya?ml$/i,
  /\.toml$/i,
  /^makefile$/i,
  /^justfile$/i,
  /^dockerfile/i,
  /\.lock$/,
];

const CI_PATTERNS = [
  /^\.github\/workflows\//,
  /^\.gitlab-ci/,
  /^\.circleci\//,
  /^\.buildkite\//,
  /^\.travis\.yml$/,
  /^Jenkinsfile/i,
];

const SENSITIVE_PATH_PATTERNS = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)id_[a-z0-9_-]+$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /service-account.*\.json$/i,
  /credentials.*\.json$/i,
  /secrets?($|[._-])/i,
  /token($|[._-])/i,
];

const LANGUAGE_BY_EXTENSION = {
  ".c": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".dart": "dart",
  ".ex": "elixir",
  ".exs": "elixir",
  ".go": "go",
  ".hs": "haskell",
  ".java": "java",
  ".js": "javascript",
  ".jsx": "javascript",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".lua": "lua",
  ".mjs": "javascript",
  ".php": "php",
  ".py": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scala": "scala",
  ".svelte": "svelte",
  ".swift": "swift",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".vue": "vue",
};

const PACKAGE_NAME = "ares-scan";
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_CACHE_PATH = join(homedir(), ".ares", "update-check.json");

function main() {
  const repoPath = resolve(process.argv[2] || ".");
  const allFiles = walkRepo(repoPath);
  const sensitiveFiles = allFiles.filter(isSensitivePath);
  const files = allFiles.filter((file) => !isSensitivePath(file));
  const packageJson = readJSON(repoPath, "package.json");

  const classified = classifyFiles(files);
  const languages = detectLanguages(files);
  const repoType = detectRepoType(files, packageJson);
  const packageManager = detectPackageManager(files, packageJson);
  const topLevelEntries = summarizeTopLevel(files);
  const largeFiles = findLargestSourceFiles(repoPath, classified.source);
  const agentTooling = summarizeAgentTooling(repoPath, files);
  const gitHotspots = findGitHotspots(repoPath, files);
  const riskSignals = findRiskSignals(repoPath, classified);
  const importantFiles = findImportantFiles(
    files,
    classified,
    repoType,
    agentTooling,
    gitHotspots,
  );
  const scripts = summarizeScripts(packageJson?.scripts || {});
  const workspacePackages = findWorkspacePackages(files);
  const inspectionPlan = buildInspectionPlan({
    classified,
    importantFiles,
    gitHotspots,
    workspacePackages,
  });
  const ares = getAresVersionSnapshot();

  const snapshot = {
    repoPath,
    generatedAt: new Date().toISOString(),
    ares,
    repoType,
    packageManager,
    fileCounts: {
      total: files.length,
      source: classified.source.length,
      test: classified.test.length,
      docs: classified.doc.length,
      config: classified.config.length,
      ci: classified.ci.length,
      excludedSensitive: sensitiveFiles.length,
    },
    languages,
    topLevelEntries,
    rootDocs: classified.doc.filter((file) => !file.includes("/")).slice(0, 10),
    rootConfigs: classified.config
      .filter((file) => !file.includes("/"))
      .slice(0, 12),
    scripts,
    ciFiles: classified.ci.slice(0, 12),
    excludedSensitiveFiles: sensitiveFiles.slice(0, 20),
    agentTooling,
    workspacePackages,
    largeFiles,
    gitHotspots,
    riskSignals,
    importantFiles,
    inspectionPlan,
    readingOrder: inspectionPlan.readingOrder,
  };

  process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
}

function walkRepo(rootPath) {
  if (existsSync(join(rootPath, ".git"))) {
    try {
      const tracked = execSync("git ls-files", {
        cwd: rootPath,
        encoding: "utf8",
        maxBuffer: 50 * 1024 * 1024,
      })
        .split("\n")
        .filter(Boolean);
      const untracked = execSync("git ls-files --others --exclude-standard", {
        cwd: rootPath,
        encoding: "utf8",
        maxBuffer: 50 * 1024 * 1024,
      })
        .split("\n")
        .filter(Boolean);

      return [...new Set([...tracked, ...untracked])]
        .map(normalizePath)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      // Fall through to manual walk.
    }
  }

  return manualWalk(rootPath, rootPath).sort((a, b) => a.localeCompare(b));
}

function manualWalk(basePath, currentPath, results = []) {
  const skip = new Set([
    ".git",
    ".hg",
    ".next",
    ".nuxt",
    ".pytest_cache",
    ".svn",
    ".tox",
    ".venv",
    "__pycache__",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "target",
    "vendor",
  ]);

  let entries = [];
  try {
    entries = readdirSync(currentPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") && !shouldIncludeHiddenEntry(entry.name)) {
      continue;
    }
    if (skip.has(entry.name)) continue;

    const fullPath = join(currentPath, entry.name);
    const relativePath = normalizePath(relative(basePath, fullPath));

    if (entry.isDirectory()) {
      manualWalk(basePath, fullPath, results);
      continue;
    }

    if (entry.isFile()) {
      results.push(relativePath);
    }
  }

  return results;
}

function shouldIncludeHiddenEntry(name) {
  return new Set([
    ".buildkite",
    ".circleci",
    ".claude",
    ".codex",
    ".cursor",
    ".cursorrules",
    ".devcontainer",
    ".gemini",
    ".github",
    ".gitlab-ci.yml",
    ".mcp.json",
    ".travis.yml",
    ".windsurfrules",
    ".env.example",
  ]).has(name);
}

function classifyFiles(files) {
  const buckets = {
    source: [],
    test: [],
    doc: [],
    config: [],
    ci: [],
    other: [],
  };

  for (const file of files) {
    const kind = classifyFile(file);
    buckets[kind].push(file);
  }

  return buckets;
}

function classifyFile(filePath) {
  const fileName = basename(filePath).toLowerCase();
  const extension = extname(filePath).toLowerCase();

  if (CI_PATTERNS.some((pattern) => pattern.test(filePath))) return "ci";
  if (TEST_PATTERNS.some((pattern) => pattern.test(filePath))) return "test";
  if (DOC_PATTERNS.some((pattern) => pattern.test(filePath))) return "doc";
  if (SOURCE_EXTENSIONS.has(extension)) return "source";
  if (
    CONFIG_PATTERNS.some(
      (pattern) => pattern.test(fileName) || pattern.test(filePath),
    )
  ) {
    return "config";
  }
  return "other";
}

function detectLanguages(files) {
  const counts = new Map();

  for (const file of files) {
    const language = LANGUAGE_BY_EXTENSION[extname(file).toLowerCase()];
    if (!language) continue;
    counts.set(language, (counts.get(language) || 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([language, count]) => ({ language, count }));
}

function detectRepoType(files, packageJson) {
  const packageJsonFiles = files.filter((file) =>
    /(^|\/)package\.json$/.test(file),
  );
  const allDeps = {
    ...(packageJson?.dependencies || {}),
    ...(packageJson?.devDependencies || {}),
    ...(packageJson?.peerDependencies || {}),
    ...(packageJson?.optionalDependencies || {}),
  };
  const goFiles = files.filter((file) => /\.go$/.test(file));
  const hasGoModule = files.includes("go.mod");

  if (
    files.includes("pnpm-workspace.yaml") ||
    files.includes("turbo.json") ||
    Array.isArray(packageJson?.workspaces) ||
    Array.isArray(packageJson?.workspaces?.packages) ||
    packageJsonFiles.length > 1
  ) {
    return "monorepo";
  }

  if (
    packageJson?.bin ||
    files.some((file) => /^bin\/.+\.(js|mjs|cjs|ts)$/.test(file)) ||
    hasDependency(allDeps, ["commander", "yargs", "cac", "oclif", "meow"])
  ) {
    return "cli";
  }

  if (
    (hasGoModule &&
      (files.some((file) => /^(cmd\/main\.go|main\.go)$/.test(file)) ||
        files.some((file) =>
          /^(cmd\/[^/]+\/main\.go|api\/|consumer\/|worker\/|handlers?\/|repository\/|repositories\/|usecases?\/|internal\/(api|handler|handlers|consumer|worker|repository|repositories|usecase|usecases)\/)/.test(
            file,
          ),
        ) ||
        goFiles.length >= 20)) ||
    hasDependency(allDeps, [
      "@nestjs/core",
      "@hapi/hapi",
      "express",
      "fastify",
      "hono",
      "koa",
      "nestjs",
    ]) ||
    files.some((file) =>
      [
        /^api\//,
        /^controllers\//,
        /^routes\//,
        /^server\.(js|mjs|cjs|ts|py|go|rs)$/,
        /^src\/server\.(js|mjs|cjs|ts|py|go|rs)$/,
      ].some((pattern) => pattern.test(file)),
    )
  ) {
    return "service";
  }

  if (
    hasDependency(allDeps, [
      "@angular/core",
      "expo",
      "next",
      "nuxt",
      "react",
      "react-native",
      "svelte",
      "vite",
      "vue",
    ]) ||
    files.some((file) =>
      [
        /^app\//,
        /^pages\//,
        /^public\//,
        /^src\/app\//,
        /^src\/pages\//,
        /^next\.config\./,
        /^vite\.config\./,
      ].some((pattern) => pattern.test(file)),
    )
  ) {
    return "app";
  }

  return "library";
}

function getAresVersionSnapshot() {
  const installedVersion = getInstalledAresVersion();
  const latestPublishedVersion = maybeGetLatestPublishedVersion();
  const updateAvailable =
    compareVersions(latestPublishedVersion, installedVersion) > 0;

  return {
    installedVersion,
    latestPublishedVersion,
    updateAvailable,
    updateCommand: updateAvailable
      ? `npm install -g ${PACKAGE_NAME}@latest && ares install-skill`
      : null,
  };
}

function getInstalledAresVersion() {
  if (process.env.ARES_INSTALLED_VERSION_OVERRIDE) {
    return process.env.ARES_INSTALLED_VERSION_OVERRIDE;
  }

  const bundledVersion = readJSONFromUrl(
    new URL("../version.json", import.meta.url),
  );
  if (bundledVersion?.version) return bundledVersion.version;

  const packageJson = readJSONFromUrl(
    new URL("../../../package.json", import.meta.url),
  );
  if (packageJson?.version) return packageJson.version;

  return "0.0.0";
}

function maybeGetLatestPublishedVersion() {
  if (process.env.ARES_NO_UPDATE_CHECK === "1") return null;
  if (process.env.ARES_LATEST_VERSION_OVERRIDE) {
    return process.env.ARES_LATEST_VERSION_OVERRIDE;
  }

  const now = Date.now();
  const cache = readUpdateCache();
  if (cache?.checkedAt && now - cache.checkedAt < UPDATE_CHECK_INTERVAL_MS) {
    return cache.latestVersion || null;
  }

  const latestVersion = fetchLatestPublishedVersion();
  if (!latestVersion) return null;

  writeUpdateCache({
    checkedAt: now,
    latestVersion,
  });
  return latestVersion;
}

function fetchLatestPublishedVersion() {
  try {
    return execSync(`npm view ${PACKAGE_NAME} version --silent`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1500,
    }).trim();
  } catch {
    return null;
  }
}

function readUpdateCache() {
  try {
    if (!existsSync(UPDATE_CACHE_PATH)) return null;
    return JSON.parse(readFileSync(UPDATE_CACHE_PATH, "utf8"));
  } catch {
    return null;
  }
}

function writeUpdateCache(payload) {
  try {
    mkdirSync(dirname(UPDATE_CACHE_PATH), { recursive: true });
    writeFileSync(UPDATE_CACHE_PATH, JSON.stringify(payload, null, 2));
  } catch {
    // best-effort cache only
  }
}

function compareVersions(left, right) {
  if (!left || !right) return 0;

  const leftParts = normalizeVersion(left);
  const rightParts = normalizeVersion(right);
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index++) {
    const leftValue = leftParts[index] || 0;
    const rightValue = rightParts[index] || 0;
    if (leftValue > rightValue) return 1;
    if (leftValue < rightValue) return -1;
  }

  return 0;
}

function normalizeVersion(version) {
  return String(version || "")
    .trim()
    .replace(/^v/, "")
    .split("-")[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isFinite(part));
}

function readJSONFromUrl(url) {
  try {
    return JSON.parse(readFileSync(url, "utf8"));
  } catch {
    return null;
  }
}

function hasDependency(allDeps, names) {
  return names.some((name) => Boolean(allDeps[name]));
}

function detectPackageManager(files, packageJson) {
  if (
    files.includes("pnpm-lock.yaml") ||
    files.includes("pnpm-workspace.yaml")
  ) {
    return "pnpm";
  }
  if (files.includes("yarn.lock")) return "yarn";
  if (files.includes("package-lock.json")) return "npm";
  if (packageJson?.packageManager) {
    return String(packageJson.packageManager).split("@")[0];
  }
  if (files.includes("Cargo.toml")) return "cargo";
  if (files.includes("go.mod")) return "go";
  if (files.includes("pyproject.toml") || files.includes("requirements.txt")) {
    return "python";
  }
  return null;
}

function summarizeTopLevel(files) {
  const counts = new Map();

  for (const file of files) {
    const topLevel = file.includes("/") ? file.split("/")[0] : "(root)";
    counts.set(topLevel, (counts.get(topLevel) || 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name, fileCount]) => ({ name, fileCount }));
}

function summarizeScripts(scripts) {
  const entries = Object.entries(scripts);
  if (entries.length === 0) return [];

  const preferredOrder = [
    "dev",
    "start",
    "build",
    "test",
    "lint",
    "check",
    "typecheck",
    "format",
  ];
  const ordered = [
    ...preferredOrder
      .filter((name) => scripts[name])
      .map((name) => [name, scripts[name]]),
    ...entries.filter(([name]) => !preferredOrder.includes(name)),
  ];

  return ordered.slice(0, 12).map(([name, command]) => ({ name, command }));
}

function summarizeAgentTooling(repoPath, files) {
  const has = (path) => files.includes(path);
  const under = (prefix) => files.filter((file) => file.startsWith(prefix));

  // Cross-tool and Claude instruction docs (root and nested).
  const instructionFiles = files.filter(
    (file) =>
      /(^|\/)(CLAUDE|AGENTS|GEMINI)\.md$/i.test(file) ||
      /(^|\/)\.cursorrules$/i.test(file) ||
      /(^|\/)\.windsurfrules$/i.test(file) ||
      file === ".github/copilot-instructions.md" ||
      file.startsWith(".cursor/rules/") ||
      file.startsWith(".github/instructions/"),
  );

  // MCP server configuration an agent can use during a task.
  const mcpFiles = files.filter(
    (file) =>
      /(^|\/)\.mcp\.json$/.test(file) ||
      /^\.mcp\//.test(file) ||
      file === ".vscode/mcp.json" ||
      file === ".cursor/mcp.json",
  );

  // Claude Code project toolkit.
  const claudeCommands = under(".claude/commands/").filter((file) =>
    /\.md$/i.test(file),
  );
  const claudeSubagents = under(".claude/agents/").filter((file) =>
    /\.md$/i.test(file),
  );
  const claudeSkills = [
    ...new Set(
      under(".claude/skills/").map((file) =>
        file.split("/").slice(0, 3).join("/"),
      ),
    ),
  ];
  const claudeHooks = under(".claude/hooks/");
  const surface = inspectAgentSurface(repoPath, files);
  const claudeSettings = files.filter((file) =>
    /^\.claude\/settings(\.local)?\.json$/.test(file),
  );

  // Secrets-safe peek: is a permissions or hooks policy configured? Only the
  // shared settings.json is read, and only boolean presence is emitted.
  let settingsPermissions = false;
  let settingsHooks = false;
  if (has(".claude/settings.json")) {
    const parsed = readJSON(repoPath, ".claude/settings.json");
    if (parsed && typeof parsed === "object") {
      settingsPermissions = Boolean(parsed.permissions);
      settingsHooks = Boolean(parsed.hooks);
    }
  }

  return {
    instructionFiles: instructionFiles.slice(0, 20),
    agentsMdStandard: files.some((file) => /(^|\/)AGENTS\.md$/i.test(file)),
    mcp: {
      present: mcpFiles.length > 0,
      configFiles: mcpFiles.slice(0, 10),
    },
    claudeToolkit: {
      commands: claudeCommands.length,
      subagents: claudeSubagents.length,
      skills: claudeSkills.length,
      hooks: claudeHooks.length,
      settingsFiles: claudeSettings,
      settingsPermissions,
      settingsHooks,
    },
    crossToolSkills: surface.crossToolSkills,
    pluginManifest: surface.pluginManifest,
    instructionWordCounts: surface.instructionWordCounts,
    autonomyEnvironment: surface.autonomyEnvironment,
    guardrails: surface.guardrails,
    workflows: surface.workflows,
    riskFlags: surface.riskFlags,
    unsafeConfig: surface.unsafeConfig,
    otherTooling: {
      cursor: files.some(
        (file) => file === ".cursorrules" || file.startsWith(".cursor/"),
      ),
      copilot:
        has(".github/copilot-instructions.md") ||
        under(".github/instructions/").length > 0,
      windsurf: has(".windsurfrules"),
      gemini:
        files.some((file) => /(^|\/)GEMINI\.md$/i.test(file)) ||
        under(".gemini/").length > 0,
    },
  };
}

function findWorkspacePackages(files) {
  return files
    .filter(
      (file) => /(^|\/)package\.json$/.test(file) && file !== "package.json",
    )
    .map((file) => file.slice(0, -"/package.json".length))
    .filter(Boolean)
    .slice(0, 20);
}

function findLargestSourceFiles(repoRoot, sourceFiles) {
  return sourceFiles
    .map((file) => ({
      path: file,
      lines: countLines(readFile(repoRoot, file)),
    }))
    .filter((file) => file.lines > 0)
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 10);
}

function findImportantFiles(
  files,
  classified,
  repoType,
  agentTooling,
  gitHotspots,
) {
  const ranked = [];
  const seen = new Set();

  const push = (path, reason) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    ranked.push({ path, reason });
  };

  for (const doc of [
    "README.md",
    "README.mdx",
    "CLAUDE.md",
    "AGENTS.md",
    "CONTRIBUTING.md",
  ]) {
    if (files.includes(doc)) {
      push(doc, "core documentation");
    }
  }

  if (agentTooling) {
    for (const mcpFile of agentTooling.mcp.configFiles) {
      push(mcpFile, "MCP server configuration available to agents");
    }
    for (const settingsFile of agentTooling.claudeToolkit.settingsFiles) {
      if (!settingsFile.endsWith("settings.local.json")) {
        push(settingsFile, "agent permissions/hooks configuration");
      }
    }
    for (const commandFile of files
      .filter(
        (file) => file.startsWith(".claude/commands/") && /\.md$/i.test(file),
      )
      .slice(0, 3)) {
      push(commandFile, "project agent command / task playbook");
    }
    for (const subagentFile of files
      .filter(
        (file) => file.startsWith(".claude/agents/") && /\.md$/i.test(file),
      )
      .slice(0, 2)) {
      push(subagentFile, "project subagent definition");
    }
  }

  for (const manifest of [
    "package.json",
    "pnpm-workspace.yaml",
    "turbo.json",
    "tsconfig.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "Dockerfile",
    "docker-compose.yml",
    "Makefile",
    "Justfile",
  ]) {
    if (files.includes(manifest)) {
      push(manifest, "root manifest or workflow config");
    }
  }

  for (const ciFile of classified.ci.slice(0, 6)) {
    push(ciFile, "automation or CI workflow");
  }

  const entrypointPatterns = [
    /^src\/index\./,
    /^src\/main\./,
    /^src\/server\./,
    /^index\./,
    /^main\./,
    /^server\./,
    /^bin\/.+/,
    /^app\/.+/,
  ];

  for (const file of classified.source) {
    if (entrypointPatterns.some((pattern) => pattern.test(file))) {
      push(file, "likely entrypoint or high-signal source file");
    }
  }

  for (const hotspot of gitHotspots.slice(0, 10)) {
    push(hotspot.path, "frequently changed git hotspot");
  }

  for (const testFile of classified.test.slice(0, 8)) {
    push(testFile, "representative automated test");
  }

  if (repoType === "monorepo") {
    for (const pkg of findWorkspacePackages(files)) {
      push(
        join(pkg, "package.json").replace(/\\/g, "/"),
        "workspace package manifest",
      );
    }
  }

  return ranked.slice(0, 45);
}

function findGitHotspots(repoPath, files) {
  try {
    const knownFiles = new Set(files);
    const output = execSync("git log -n 200 --name-only --pretty=format:", {
      cwd: repoPath,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const changes = new Map();
    for (const path of output.split("\n").map((line) => line.trim())) {
      if (!path || !knownFiles.has(path) || isSensitivePath(path)) continue;
      changes.set(path, (changes.get(path) || 0) + 1);
    }
    return [...changes.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 20)
      .map(([path, changeCount]) => ({ path, changeCount }));
  } catch {
    return [];
  }
}

function findRiskSignals(repoPath, classified) {
  const definitions = [
    ["unfinished_work", /\b(?:TODO|FIXME|HACK|XXX)\b/],
    [
      "skipped_or_focused_tests",
      /\b(?:it|test|describe)\.(?:skip|only|todo)\b|@pytest\.mark\.skip|\bt\.Skip\(/,
    ],
    [
      "type_or_lint_suppressions",
      /@ts-ignore|@ts-expect-error|eslint-disable|biome-ignore|#\s*type:\s*ignore|nolint/,
    ],
    [
      "empty_or_broad_error_handling",
      /catch\s*\([^)]*\)\s*\{\s*\}|except\s+(?:Exception|BaseException)\s*:/,
    ],
  ];
  const files = [...classified.source, ...classified.test];

  return definitions.map(([signal, pattern]) => {
    const examples = [];
    let count = 0;
    for (const path of files) {
      const content = readFile(repoPath, path);
      if (!content || content.length > 500_000) continue;
      for (const [index, line] of content.split("\n").entries()) {
        if (!pattern.test(line)) continue;
        count++;
        if (examples.length < 8) {
          examples.push({
            path,
            line: index + 1,
            text: line.trim().slice(0, 120),
          });
        }
      }
    }
    return { signal, count, examples };
  });
}

function buildInspectionPlan({
  classified,
  importantFiles,
  gitHotspots,
  workspacePackages,
}) {
  const sourceCount = classified.source.length;
  const sizeClass =
    sourceCount <= 25 ? "small" : sourceCount <= 150 ? "medium" : "large";
  const limits =
    sizeClass === "small"
      ? { source: sourceCount, test: classified.test.length, total: 50 }
      : sizeClass === "medium"
        ? { source: 15, test: 8, total: 35 }
        : { source: 25, test: 12, total: 55 };
  const selected = [];
  const seen = new Set();
  const push = (path, reason) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    selected.push({ path, reason });
  };

  for (const entry of importantFiles) push(entry.path, entry.reason);
  for (const hotspot of gitHotspots) {
    push(
      hotspot.path,
      "git hotspot requiring contradiction and blast-radius review",
    );
  }
  for (const path of sampleAcrossTopLevel(classified.source, limits.source)) {
    push(path, "topology-stratified source sample");
  }
  for (const path of sampleAcrossTopLevel(classified.test, limits.test)) {
    push(path, "topology-stratified test sample");
  }

  const targets = selected.slice(0, limits.total);
  return {
    sizeClass,
    strategy:
      sizeClass === "small"
        ? "Inspect all meaningful source and test files when context permits."
        : "Inspect every major surface plus entrypoints, package boundaries, git hotspots, and topology-stratified source/test samples.",
    workspaceCoverageTarget:
      workspacePackages.length > 0
        ? "Inspect every workspace manifest and representative source/test evidence from each major workspace."
        : "Not a detected workspace repository.",
    minimums: {
      source: Math.min(limits.source, sourceCount),
      test: Math.min(limits.test, classified.test.length),
      ci: classified.ci.length,
      config: Math.min(8, classified.config.length),
    },
    targets,
    readingOrder: targets.slice(0, 30).map((entry) => entry.path),
  };
}

function sampleAcrossTopLevel(files, limit) {
  const groups = new Map();
  for (const file of files) {
    const topLevel = file.includes("/") ? file.split("/")[0] : "(root)";
    if (!groups.has(topLevel)) groups.set(topLevel, []);
    groups.get(topLevel).push(file);
  }

  const output = [];
  const queues = [...groups.values()];
  while (output.length < limit && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next) output.push(next);
      if (output.length >= limit) break;
    }
  }
  return output;
}

function readJSON(rootPath, filePath) {
  try {
    return JSON.parse(readFileSync(join(rootPath, filePath), "utf8"));
  } catch {
    return null;
  }
}

function readFile(rootPath, filePath) {
  try {
    return readFileSync(join(rootPath, filePath), "utf8");
  } catch {
    return "";
  }
}

function countLines(content) {
  if (!content) return 0;
  return content.split("\n").length;
}

function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

function isSensitivePath(filePath) {
  return SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(filePath));
}

main();
