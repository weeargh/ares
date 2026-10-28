import { readFileSync } from "node:fs";
import { join } from "node:path";

// Shared by the /ares snapshot script and the CLI evidence collector. Emits
// only booleans, counts, and file paths; never config values, which can hold
// tokens.

const REMOTE_FETCH_PATTERN =
  /\b(curl|wget|iwr|Invoke-WebRequest)\b|https?:\/\/|\b(npx|bunx|pnpm\s+dlx)\s+(-y|--yes)\b|\|\s*(sh|bash|zsh|python3?|node)\b/i;
const SECRET_KEY_PATTERN = /(TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_?KEY)/i;
const PACKAGE_RUNNERS = new Set(["npx", "bunx", "uvx", "pnpx"]);

export const UNSAFE_AGENT_CONFIG_FLAGS = [
  "bypassPermissionsDefault",
  "wildcardShellAllow",
  "hooksFetchRemote",
  "mcpInlineSecretLike",
  "workflowScriptInjection",
];

// Triggers whose payload (issue text, comments, review bodies, fork code) can
// be written by someone outside the project.
const UNTRUSTED_TRIGGERS = [
  "issues",
  "issue_comment",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "discussion",
  "discussion_comment",
  "workflow_run",
];
const AGENT_ACTION_PATTERN =
  /uses:\s*[^\s#]*(claude-code(-base)?-action|codex-action|run-gemini-cli|gemini-cli|aider|opencode|cursor-agent|copilot-swe|devin)/i;
const AGENT_RUN_PATTERN =
  /\b(claude\s+(-p|--print)|codex\s+exec|gemini\s+(-p|--prompt)|aider\s+--message|opencode\s+run|cursor-agent\s+-p)\b/i;
const UNTRUSTED_EXPRESSION_PATTERN =
  /\$\{\{\s*github\.(event\.(issue|comment|review|review_comment|pull_request|discussion|head_commit|commits|pages)[\w.[\]*]*\.(title|body|message|name|label|ref|email|default_branch)|head_ref)\b[^}]*\}\}/i;
const AUTHOR_GATE_PATTERN =
  /author_association|github\.actor\s*==|allowed_(users|bots|non_write_users)|github\.event\.sender\.(login|type)\s*==|contains\(\s*fromJSON\([^)]*(OWNER|MEMBER|COLLABORATOR)/i;

export function inspectAgentSurface(repoPath, files) {
  const has = (path) => files.includes(path);
  const settings = has(".claude/settings.json")
    ? readJSON(repoPath, ".claude/settings.json")
    : null;
  const mcpFiles = files.filter(
    (file) =>
      /(^|\/)\.mcp\.json$/.test(file) ||
      file === ".vscode/mcp.json" ||
      file === ".cursor/mcp.json",
  );
  const mcpServers = mcpFiles.flatMap((file) => {
    const parsed = readJSON(repoPath, file);
    const servers = parsed?.mcpServers || parsed?.servers || {};
    return typeof servers === "object" ? Object.values(servers) : [];
  });
  const hookCommands = collectHookCommands(settings?.hooks);
  const allow = Array.isArray(settings?.permissions?.allow)
    ? settings.permissions.allow.map(String)
    : [];

  const workflows = inspectWorkflows(repoPath, files);
  const riskFlags = {
    // Personal settings belong in .gitignore, not in the shared checkout.
    localSettingsCommitted: has(".claude/settings.local.json"),
    bypassPermissionsDefault:
      settings?.permissions?.defaultMode === "bypassPermissions",
    wildcardShellAllow: allow.some((rule) =>
      /^Bash(\(\s*(\*|:\*)?\s*\))?$/.test(rule.trim()),
    ),
    hooksFetchRemote: hookCommands.some((command) =>
      REMOTE_FETCH_PATTERN.test(command),
    ),
    sessionStartHooks: countHooks(settings?.hooks?.SessionStart),
    mcpUnpinnedPackages: mcpServers.filter(isUnpinnedPackageServer).length,
    mcpInlineSecretLike: mcpServers.some(hasInlineSecretLikeEnv),
    // Untrusted text interpolated straight into a shell step.
    workflowScriptInjection: workflows.scriptInjection.length > 0,
    // Untrusted text reaches an agent that holds write access or secrets.
    injectableAgentWorkflows: workflows.injectableAgents.length,
  };

  const deny = Array.isArray(settings?.permissions?.deny)
    ? settings.permissions.deny.map(String)
    : [];
  const guardrails = {
    denyRules: deny.length,
    denyCoversSecrets: deny.some((rule) =>
      /\.env|secret|credential|\.pem|\.key|id_rsa|\.aws|\.ssh/i.test(rule),
    ),
    askRules: Array.isArray(settings?.permissions?.ask)
      ? settings.permissions.ask.length
      : 0,
    sandboxConfigured: Boolean(settings?.sandbox),
    preToolUseHooks: countHooks(settings?.hooks?.PreToolUse),
  };

  return {
    riskFlags,
    guardrails,
    workflows,
    unsafeConfig: UNSAFE_AGENT_CONFIG_FLAGS.filter((flag) => riskFlags[flag]),
    autonomyEnvironment: summarizeAutonomyEnvironment(files),
    instructionWordCounts: countInstructionWords(repoPath, files),
    crossToolSkills: [
      ...new Set(
        files
          .filter((file) => /^\.agents\/skills\/[^/]+\/SKILL\.md$/i.test(file))
          .map((file) => file.split("/").slice(0, 3).join("/")),
      ),
    ].length,
    pluginManifest: files.some((file) =>
      /^\.claude-plugin\/(plugin|marketplace)\.json$/.test(file),
    ),
  };
}

function summarizeAutonomyEnvironment(files) {
  const cloudAgentSetup = files.filter(
    (file) =>
      file === ".github/workflows/copilot-setup-steps.yml" ||
      file === ".github/workflows/copilot-setup-steps.yaml" ||
      file === ".cursor/environment.json" ||
      /^\.codex\/(setup|environment)/.test(file) ||
      /^\.claude\/(setup|environment)/.test(file) ||
      /^\.jules\//.test(file),
  );
  return {
    devcontainer: files.some((file) => file.startsWith(".devcontainer/")),
    container: files.some((file) =>
      /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/.test(file),
    ),
    toolchainPin: files.some((file) =>
      /^(\.tool-versions|mise\.toml|\.mise\.toml|\.nvmrc|\.node-version|\.python-version|rust-toolchain(\.toml)?|flake\.nix|devbox\.json|\.go-version)$/.test(
        file,
      ),
    ),
    envExample: files.some((file) =>
      /(^|\/)\.env\.(example|sample|template)$/.test(file),
    ),
    cloudAgentSetup: cloudAgentSetup.slice(0, 10),
  };
}

function countInstructionWords(repoPath, files) {
  return files
    .filter((file) => /^(CLAUDE|AGENTS|GEMINI)\.md$/i.test(file))
    .map((file) => ({
      path: file,
      words: readText(repoPath, file).split(/\s+/).filter(Boolean).length,
    }));
}

function collectHookCommands(hooks) {
  if (!hooks || typeof hooks !== "object") return [];
  const commands = [];
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    if (typeof value.command === "string") commands.push(value.command);
    if (Array.isArray(value.hooks)) value.hooks.forEach(visit);
  };
  Object.values(hooks).forEach(visit);
  return commands;
}

function countHooks(entries) {
  return Array.isArray(entries) ? collectHookCommands({ entries }).length : 0;
}

function isUnpinnedPackageServer(server) {
  if (!server || !PACKAGE_RUNNERS.has(String(server.command || ""))) {
    return false;
  }
  const args = Array.isArray(server.args) ? server.args.map(String) : [];
  const spec = args.find((arg) => !arg.startsWith("-"));
  if (!spec) return false;
  if (/@latest$/.test(spec)) return true;
  // A scoped package carries its first "@" at index 0; a version adds another.
  const versionAt = spec.startsWith("@")
    ? spec.indexOf("@", 1)
    : spec.indexOf("@");
  const pythonPinned = /==/.test(spec);
  return versionAt === -1 && !pythonPinned;
}

function hasInlineSecretLikeEnv(server) {
  const env = server?.env;
  if (!env || typeof env !== "object") return false;
  return Object.entries(env).some(
    ([key, value]) =>
      SECRET_KEY_PATTERN.test(key) &&
      typeof value === "string" &&
      value.trim() !== "" &&
      !/^\$\{?[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}?$/.test(value.trim()),
  );
}

function readJSON(rootPath, filePath) {
  try {
    return JSON.parse(readFileSync(join(rootPath, filePath), "utf8"));
  } catch {
    return null;
  }
}

function readText(rootPath, filePath) {
  try {
    return readFileSync(join(rootPath, filePath), "utf8");
  } catch {
    return "";
  }
}

function inspectWorkflows(repoPath, files) {
  const result = {
    agentWorkflows: [],
    injectableAgents: [],
    scriptInjection: [],
  };
  const workflowFiles = files.filter((file) =>
    /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file),
  );
  for (const file of workflowFiles) {
    const text = readText(repoPath, file);
    if (!text) continue;
    const triggers = UNTRUSTED_TRIGGERS.filter((trigger) =>
      new RegExp(`(^|[\\s,\\[{-])${trigger}\\s*(:|,|\\]|$)`, "m").test(
        onBlock(text),
      ),
    );
    if (triggers.length > 0 && hasUntrustedRunInterpolation(text)) {
      result.scriptInjection.push(file);
    }
    const usesAgent =
      AGENT_ACTION_PATTERN.test(text) || AGENT_RUN_PATTERN.test(text);
    if (!usesAgent) continue;
    const writeAccess =
      /permissions:\s*write-all/.test(text) ||
      /^\s+(contents|pull-requests|issues|actions|packages|id-token|deployments):\s*write\b/m.test(
        text,
      ) ||
      // No permissions block falls back to the repo default, often write.
      !/(^|\n)\s*permissions:/.test(text);
    const secrets = /\$\{\{\s*secrets\.(?!GITHUB_TOKEN\b)[A-Z0-9_]+/i.test(
      text,
    );
    const gated = AUTHOR_GATE_PATTERN.test(text);
    const entry = { file, triggers, writeAccess, secrets, gated };
    result.agentWorkflows.push(entry);
    if (triggers.length > 0 && (writeAccess || secrets) && !gated) {
      result.injectableAgents.push(file);
    }
  }
  return result;
}

// The workflow's trigger section, so job keys named like events do not match.
function onBlock(text) {
  const match = text.match(/^(on|"on"|'on'):([\s\S]*?)(?=^\S|(?![\s\S]))/m);
  if (match) return `${match[1]}:${match[2]}`;
  const inline = text.match(/^(on|"on"|'on'):.*$/m);
  return inline ? inline[0] : "";
}

function hasUntrustedRunInterpolation(text) {
  const lines = text.split("\n");
  let runIndent = -1;
  for (const line of lines) {
    const indent = line.search(/\S/);
    const runMatch = line.match(/^(\s*)(-\s+)?run:\s*(.*)$/);
    if (runMatch) {
      runIndent = runMatch[1].length + (runMatch[2] ? runMatch[2].length : 0);
      if (UNTRUSTED_EXPRESSION_PATTERN.test(runMatch[3])) return true;
      continue;
    }
    if (runIndent >= 0) {
      if (indent !== -1 && indent <= runIndent) {
        runIndent = -1;
      } else if (UNTRUSTED_EXPRESSION_PATTERN.test(line)) {
        return true;
      }
    }
  }
  return false;
}
