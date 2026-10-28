import { inspectAgentSurface } from "../../skills/ares/scripts/agent-surface.mjs";
import { fileExists, readFile } from "../utils.mjs";

// Agent-era security: what an autonomous agent can leak, run, or be tricked
// into running from this checkout.
export function analyzeSEC(ctx) {
  const { repoPath, files } = ctx;
  const findings = [];
  const { riskFlags, guardrails, workflows } = inspectAgentSurface(
    repoPath,
    files,
  );

  // ── Committed agent config that auto-runs or over-grants ───────────────
  const unsafe = [
    ["bypassPermissionsDefault", "defaultMode bypassPermissions committed"],
    ["wildcardShellAllow", "unrestricted Bash allow rule committed"],
    ["hooksFetchRemote", "hook command fetches or pipes remote code"],
    ["mcpInlineSecretLike", "MCP config holds an inline secret-like value"],
    [
      "workflowScriptInjection",
      `untrusted event text interpolated into a shell step (${workflows.scriptInjection.join(", ")})`,
    ],
  ].filter(([flag]) => riskFlags[flag]);
  findings.push({
    signal: "unsafe_agent_config",
    value: unsafe.length,
    impact: unsafe.length > 0 ? -2 * unsafe.length : 1,
    detail:
      unsafe.length > 0
        ? `Unsafe committed agent config: ${unsafe.map(([, label]) => label).join("; ")}`
        : "No unsafe committed agent config detected",
  });

  if (workflows.agentWorkflows.length > 0) {
    findings.push({
      signal: "injectable_agent_workflows",
      value: workflows.injectableAgents,
      impact:
        workflows.injectableAgents.length > 0
          ? -Math.min(3, 1.5 * workflows.injectableAgents.length)
          : 0.5,
      detail:
        workflows.injectableAgents.length > 0
          ? `Agent workflows read untrusted issue/comment/PR text while holding write access or secrets, with no author gate: ${workflows.injectableAgents.join(", ")}`
          : `${workflows.agentWorkflows.length} agent workflow(s) are scoped or gated against untrusted triggers`,
    });
  }

  if (riskFlags.localSettingsCommitted) {
    findings.push({
      signal: "local_settings_committed",
      value: true,
      impact: -0.5,
      detail:
        ".claude/settings.local.json is tracked; personal permissions leak into every clone",
    });
  }

  if (riskFlags.mcpUnpinnedPackages > 0) {
    findings.push({
      signal: "mcp_unpinned_packages",
      value: riskFlags.mcpUnpinnedPackages,
      impact: -Math.min(1.5, 0.5 * riskFlags.mcpUnpinnedPackages),
      detail: `${riskFlags.mcpUnpinnedPackages} MCP server(s) launch an unpinned package via npx/uvx/bunx`,
    });
  }

  // ── Explicit guardrails ────────────────────────────────────────────────
  findings.push({
    signal: "permission_deny_rules",
    value: guardrails.denyRules,
    impact: guardrails.denyCoversSecrets
      ? 1.5
      : guardrails.denyRules > 0
        ? 0.75
        : 0,
    detail: guardrails.denyCoversSecrets
      ? "Permission deny rules cover secret-bearing paths"
      : guardrails.denyRules > 0
        ? `${guardrails.denyRules} permission deny rule(s), none covering secrets`
        : "No committed permission deny rules",
  });
  if (guardrails.sandboxConfigured || guardrails.preToolUseHooks > 0) {
    findings.push({
      signal: "runtime_guardrails",
      value: true,
      impact: 0.5,
      detail: guardrails.sandboxConfigured
        ? "Agent sandbox settings committed"
        : `${guardrails.preToolUseHooks} PreToolUse guard hook(s)`,
    });
  }

  // ── Secret hygiene ─────────────────────────────────────────────────────
  const gitignore = readFile(repoPath, ".gitignore") || "";
  const ignoresEnv = /(^|\n)\s*\/?\.env/.test(gitignore);
  const committedEnv = files.filter((file) =>
    /(^|\/)\.env(\.(local|production|prod|development|dev))?$/.test(file),
  );
  findings.push({
    signal: "env_secret_hygiene",
    value: committedEnv.length === 0,
    impact: committedEnv.length > 0 ? -2 : ignoresEnv ? 1 : 0,
    detail:
      committedEnv.length > 0
        ? `Live env file(s) tracked: ${committedEnv.slice(0, 3).join(", ")}`
        : ignoresEnv
          ? ".gitignore excludes .env files"
          : ".gitignore does not exclude .env files",
  });

  // ── CI supply chain an agent's PR flows through ────────────────────────
  const workflowFiles = files.filter((file) =>
    /^\.github\/workflows\/.+\.ya?ml$/.test(file),
  );
  const workflowText = workflowFiles
    .map((file) => readFile(repoPath, file) || "")
    .join("\n");
  const uses = [...workflowText.matchAll(/uses:\s*([^\s#]+)/g)]
    .map((match) => match[1])
    .filter((ref) => !ref.startsWith("./") && !ref.startsWith("docker://"));
  const shaPinned = uses.filter((ref) => /@[0-9a-f]{40}$/.test(ref)).length;

  if (workflowFiles.length > 0) {
    findings.push({
      signal: "ci_token_scope",
      value: /(^|\n)\s*permissions:/.test(workflowText),
      impact: /(^|\n)\s*permissions:/.test(workflowText) ? 0.5 : 0,
      detail: /(^|\n)\s*permissions:/.test(workflowText)
        ? "Workflows declare explicit token permissions"
        : "Workflows rely on default token permissions",
    });
    findings.push({
      signal: "actions_pinned",
      value: uses.length > 0 ? shaPinned / uses.length : 1,
      impact: uses.length > 0 && shaPinned / uses.length >= 0.8 ? 0.5 : 0,
      detail: `${shaPinned}/${uses.length} third-party actions pinned to a commit SHA`,
    });
    if (/pull_request_target/.test(workflowText)) {
      findings.push({
        signal: "pull_request_target",
        value: true,
        impact: -1,
        detail:
          "pull_request_target runs untrusted PR code with repo secrets; agent-authored PRs widen that path",
      });
    }
    const secretScan =
      /gitleaks|trufflehog|detect-secrets|secret[-_ ]?scan|ggshield/i.test(
        workflowText,
      ) || files.some((file) => /(^|\/)\.gitleaks\.toml$/.test(file));
    findings.push({
      signal: "secret_scanning",
      value: secretScan,
      impact: secretScan ? 1 : 0,
      detail: secretScan
        ? "Secret scanning wired into CI or config"
        : "No secret scanning found",
    });
  }

  const lockfile = files.some((file) =>
    /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/.test(
      file,
    ),
  );
  findings.push({
    signal: "dependency_lockfile",
    value: lockfile,
    impact: lockfile ? 1 : -0.5,
    detail: lockfile
      ? "Dependency lockfile committed"
      : "No dependency lockfile; agent installs are not reproducible",
  });

  const dependencyAutomation = files.some((file) =>
    /^(\.github\/dependabot\.ya?ml|renovate\.json5?|\.github\/renovate\.json5?|\.renovaterc(\.json)?)$/.test(
      file,
    ),
  );
  if (dependencyAutomation) {
    findings.push({
      signal: "dependency_automation",
      value: true,
      impact: 0.5,
      detail: "Dependency update automation configured",
    });
  }

  // ── Written security boundaries for agents ─────────────────────────────
  const agentDoc = fileExists(repoPath, "AGENTS.md", "CLAUDE.md");
  const agentText = agentDoc ? readFile(repoPath, agentDoc) || "" : "";
  const statesBoundaries =
    /secret|credential|production|prod\b|destructive|never (run|push|commit|deploy)|do not (run|push|commit|deploy)/i.test(
      agentText,
    );
  findings.push({
    signal: "agent_security_guidance",
    value: statesBoundaries,
    impact: statesBoundaries ? 0.5 : 0,
    detail: statesBoundaries
      ? `${agentDoc} states security or destructive-action boundaries`
      : "No agent-facing security boundaries documented",
  });
  if (fileExists(repoPath, "SECURITY.md", ".github/SECURITY.md")) {
    findings.push({
      signal: "security_policy",
      value: true,
      impact: 0.25,
      detail: "SECURITY.md present",
    });
  }

  // ── Score ──────────────────────────────────────────────────────────────
  const totalImpact = findings.reduce(
    (sum, finding) => sum + finding.impact,
    0,
  );
  // Same hard limits as the LLM gates, so the scanner never outranks them.
  const ceiling =
    committedEnv.length > 0
      ? 3
      : unsafe.length > 0
        ? 4
        : workflows.injectableAgents.length > 0
          ? 6
          : 10;
  const score = Math.max(
    0,
    Math.min(ceiling, Math.round((totalImpact + 3) * 1.0 * 10) / 10),
  );

  const recommendations = [];
  if (unsafe.length > 0)
    recommendations.push(
      "Remove auto-approving or remote-fetching agent config from the shared checkout; move personal grants to untracked settings.local.json.",
    );
  if (workflows.injectableAgents.length > 0)
    recommendations.push(
      "Gate agent workflows on author_association (OWNER/MEMBER/COLLABORATOR), drop write permissions and secrets the agent does not need, and treat issue and comment text as untrusted input.",
    );
  if (riskFlags.workflowScriptInjection)
    recommendations.push(
      "Pass untrusted event fields through env variables instead of interpolating github.event expressions into run steps.",
    );
  if (riskFlags.mcpUnpinnedPackages > 0)
    recommendations.push(
      "Pin MCP server packages to exact versions so a compromised release cannot run on every agent session.",
    );
  if (!guardrails.denyCoversSecrets)
    recommendations.push(
      "Commit permission deny rules for secret-bearing paths (for example `Read(./.env*)`, `Read(./secrets/**)`).",
    );
  if (committedEnv.length > 0)
    recommendations.push(
      "Untrack live env files, rotate anything they contained, and ship a `.env.example` instead.",
    );
  if (!statesBoundaries)
    recommendations.push(
      "State in the agent instruction file which actions are off-limits (production access, migrations, publishing, force-push) and how secrets are provided.",
    );

  return {
    category: "Agent Security & Blast Radius",
    code: "SEC",
    score,
    findings,
    recommendations,
  };
}
