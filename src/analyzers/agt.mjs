import { fileExists, mdHasSections, readFile, readJSON } from "../utils.mjs";

const STUB_WORDS = 80;
const CONTEXT_BUDGET_WORDS = 3000;
const NON_SCRIPT_SUBCOMMANDS = new Set([
  "install",
  "i",
  "ci",
  "add",
  "exec",
  "dlx",
  "x",
  "create",
  "init",
  "publish",
  "version",
  "link",
]);

export function analyzeAGT(ctx) {
  const { repoPath, files } = ctx;
  const findings = [];

  // ── Canonical agent instructions ───────────────────────────────────────
  const agentDoc = fileExists(
    repoPath,
    "CLAUDE.md",
    "claude.md",
    ".claude/CLAUDE.md",
    "AGENTS.md",
    "agents.md",
  );
  if (agentDoc) {
    const content = readFile(repoPath, agentDoc);
    const wordCount = content ? content.split(/\s+/).filter(Boolean).length : 0;
    const isStub = wordCount < STUB_WORDS;

    findings.push({
      signal: "agent_doc_exists",
      value: true,
      impact: isStub ? 0.5 : 2.5,
      detail: isStub
        ? `${agentDoc} is a stub (${wordCount} words)`
        : `${agentDoc} found (${wordCount} words)`,
    });

    // A stub gets no section credit, however many headings it lists.
    if (content && !isStub) {
      const sections = mdHasSections(content, [
        "build",
        "test",
        "lint",
        "structure",
        "architecture",
        "pattern",
        "convention",
        "style",
        "anti-pattern",
        "don't",
        "avoid",
        "important",
        "commands",
        "setup",
        "workflow",
        "database",
        "api",
        "migration",
        "deploy",
        "common task",
        "example",
      ]);

      const hasCommands =
        sections.build ||
        sections.test ||
        sections.lint ||
        sections.commands ||
        sections.setup;
      const hasPatterns =
        sections.pattern || sections.convention || sections.style;
      const hasAntiPatterns =
        sections["anti-pattern"] || sections["don't"] || sections.avoid;
      const hasWorkflows =
        sections["common task"] ||
        sections.workflow ||
        sections.example ||
        sections.migration;

      findings.push({
        signal: "agent_doc_commands",
        value: !!hasCommands,
        impact: hasCommands ? 1 : 0,
        detail: hasCommands
          ? `${agentDoc} includes build/test/lint commands`
          : `${agentDoc} missing build/test/lint commands`,
      });

      findings.push({
        signal: "agent_doc_patterns",
        value: !!hasPatterns,
        impact: hasPatterns ? 1 : 0,
        detail: hasPatterns
          ? `${agentDoc} documents coding patterns/conventions`
          : `${agentDoc} missing coding patterns section`,
      });

      findings.push({
        signal: "agent_doc_antipatterns",
        value: !!hasAntiPatterns,
        impact: hasAntiPatterns ? 0.5 : 0,
        detail: hasAntiPatterns
          ? `${agentDoc} includes anti-patterns / things to avoid`
          : `${agentDoc} missing anti-patterns section`,
      });

      findings.push({
        signal: "agent_doc_workflows",
        value: !!hasWorkflows,
        impact: hasWorkflows ? 0.5 : 0,
        detail: hasWorkflows
          ? `${agentDoc} includes common task workflows or examples`
          : `${agentDoc} missing common task workflows`,
      });

      // Length is never rewarded; past the context budget it costs.
      findings.push({
        signal: "agent_doc_size",
        value: wordCount,
        impact: wordCount > CONTEXT_BUDGET_WORDS ? -0.5 : 0,
        detail:
          wordCount > CONTEXT_BUDGET_WORDS
            ? `${agentDoc} is ${wordCount} words; over ${CONTEXT_BUDGET_WORDS} it crowds the task out of context`
            : `${agentDoc} is ${wordCount} words (within context budget)`,
      });

      const accuracy = checkReferences(repoPath, files, content);
      findings.push({
        signal: "agent_doc_accuracy",
        value: accuracy,
        impact:
          accuracy.total < 3
            ? 0
            : accuracy.ratio >= 0.9
              ? 0.75
              : accuracy.ratio < 0.7
                ? -1
                : 0,
        detail:
          accuracy.total < 3
            ? `${agentDoc} references too few concrete commands or paths to verify`
            : `${accuracy.resolved}/${accuracy.total} commands and paths in ${agentDoc} resolve${accuracy.missing.length ? ` (missing: ${accuracy.missing.slice(0, 3).join(", ")})` : ""}`,
      });
    }
  } else {
    findings.push({
      signal: "agent_doc_exists",
      value: false,
      impact: 0,
      detail: "No CLAUDE.md or AGENTS.md found",
    });
  }

  // ── Claude Code toolkit: credit substance, not folders ─────────────────
  const toolkitFiles = files.filter((file) =>
    /^\.claude\/(commands|agents|skills)\/.+\.md$/i.test(file),
  );
  const substantive = toolkitFiles.filter(
    (file) =>
      stripFrontmatter(readFile(repoPath, file) || "").trim().length >= 200,
  );
  if (toolkitFiles.length > 0) {
    findings.push({
      signal: "claude_toolkit",
      value: { files: toolkitFiles.length, substantive: substantive.length },
      impact: substantive.length > 0 ? 0.5 : 0,
      detail:
        substantive.length > 0
          ? `${substantive.length}/${toolkitFiles.length} .claude/ commands, subagents, or skills have real content`
          : `${toolkitFiles.length} .claude/ toolkit file(s), all stubs; no credit`,
    });
  }

  // ── Cursor rules ───────────────────────────────────────────────────────
  const cursorRules = fileExists(repoPath, ".cursorrules", ".cursor/rules");
  const cursorDir = files.filter((f) => f.startsWith(".cursor/rules/"));

  if (cursorRules || cursorDir.length > 0) {
    findings.push({
      signal: "cursor_rules",
      value: true,
      impact: 0.25,
      detail:
        cursorDir.length > 0
          ? `${cursorDir.length} Cursor rule files in .cursor/rules/`
          : ".cursorrules file found",
    });
  } else {
    findings.push({
      signal: "cursor_rules",
      value: false,
      impact: 0,
      detail: "No .cursorrules or .cursor/rules/ found",
    });
  }

  // ── GitHub Copilot instructions ────────────────────────────────────────
  const copilotInstructions = fileExists(
    repoPath,
    ".github/copilot-instructions.md",
  );
  findings.push({
    signal: "copilot_instructions",
    value: !!copilotInstructions,
    impact: copilotInstructions ? 0.25 : 0,
    detail: copilotInstructions
      ? "GitHub Copilot instructions found"
      : "No .github/copilot-instructions.md",
  });

  // ── Multi-agent support (has 2+ agent configs) ─────────────────────────
  const agentConfigs = [
    agentDoc,
    cursorRules || cursorDir.length > 0,
    copilotInstructions,
  ].filter(Boolean).length;
  if (agentConfigs >= 2) {
    findings.push({
      signal: "multi_agent_support",
      value: agentConfigs,
      impact: 0.25,
      detail: `${agentConfigs} different agent instruction files (multi-agent support)`,
    });
  }

  // ── .github/ISSUE_TEMPLATE or PR template ──────────────────────────────
  const issueTemplate = files.some((f) => /\.github\/ISSUE_TEMPLATE/i.test(f));
  const prTemplate = fileExists(
    repoPath,
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/pull_request_template.md",
  );
  findings.push({
    signal: "pr_template",
    value: !!(issueTemplate || prTemplate),
    impact: prTemplate ? 0.5 : 0,
    detail:
      [prTemplate && "PR template", issueTemplate && "Issue templates"]
        .filter(Boolean)
        .join(", ") || "No PR/issue templates",
  });

  // ── Code generators / scaffolding ──────────────────────────────────────
  const generators = files.filter(
    (f) =>
      /generate|scaffold|template|plop|hygen/i.test(f) &&
      /\.(js|ts|mjs|json|yml)$/.test(f),
  );
  findings.push({
    signal: "code_generators",
    value: generators.length > 0,
    impact: generators.length > 0 ? 0.5 : 0,
    detail:
      generators.length > 0
        ? `${generators.length} generator/scaffold configs: ${generators.slice(0, 3).join(", ")}`
        : "No code generators/scaffolding tools",
  });

  // ── Score ──────────────────────────────────────────────────────────────
  const totalImpact = findings.reduce((s, f) => s + f.impact, 0);
  const score = Math.max(
    0,
    Math.min(10, Math.round(totalImpact * 1.15 * 10) / 10),
  );

  const recommendations = [];
  if (!agentDoc)
    recommendations.push(
      "Create one canonical agent instruction file at repo root (`CLAUDE.md` or `AGENTS.md`). Include commands, structure, patterns, anti-patterns, and common workflows.",
    );
  if (
    agentDoc &&
    !findings.find((f) => f.signal === "agent_doc_commands")?.value
  )
    recommendations.push(
      `Document the standard validation commands in ${agentDoc}`,
    );
  if (
    agentDoc &&
    !findings.find((f) => f.signal === "agent_doc_antipatterns")?.value
  )
    recommendations.push(
      `Add an anti-patterns section to ${agentDoc} so agents know what to avoid`,
    );
  if (
    agentDoc &&
    !findings.find((f) => f.signal === "agent_doc_workflows")?.value
  )
    recommendations.push(
      `Add common task workflows or examples to ${agentDoc}`,
    );

  return {
    category: "Agent Guidance & Guardrails",
    code: "AGT",
    score,
    findings,
    recommendations,
  };
}

// Checks inline-code commands and paths in the agent doc against the repo, so
// guidance that names dead scripts or paths stops earning credit.
function checkReferences(repoPath, files, content) {
  const scripts = readJSON(repoPath, "package.json")?.scripts || null;
  const makefile = readFile(repoPath, "Makefile") || "";
  const spans = [...content.matchAll(/`([^`\n]+)`/g)].map((match) =>
    match[1].trim(),
  );
  const checked = new Map();

  for (const span of spans) {
    const npm = span.match(/^(npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)/);
    if (npm && scripts && !NON_SCRIPT_SUBCOMMANDS.has(npm[2])) {
      checked.set(span, Boolean(scripts[npm[2]]));
      continue;
    }
    const make = span.match(/^make\s+([\w.-]+)/);
    if (make) {
      checked.set(
        span,
        new RegExp(`^${make[1].replace(/[.]/g, "\\.")}\\s*:`, "m").test(
          makefile,
        ),
      );
      continue;
    }
    const looksLikePath =
      /^[\w.@-]+(\/[\w.@-]+)+\/?$/.test(span) ||
      /^[\w-]+\.(mjs|js|ts|tsx|py|go|rs|json|ya?ml|toml|md)$/.test(span);
    if (looksLikePath && !span.includes("://")) {
      const target = span.replace(/\/$/, "");
      checked.set(
        span,
        files.includes(target) ||
          files.some(
            (file) =>
              file.startsWith(`${target}/`) ||
              (!target.includes("/") && file.endsWith(`/${target}`)),
          ),
      );
    }
  }

  const missing = [...checked].filter(([, ok]) => !ok).map(([span]) => span);
  const total = checked.size;
  return {
    total,
    resolved: total - missing.length,
    ratio: total === 0 ? 0 : (total - missing.length) / total,
    missing,
  };
}

function stripFrontmatter(text) {
  return text.replace(/^---\n[\s\S]*?\n---\n?/, "");
}
