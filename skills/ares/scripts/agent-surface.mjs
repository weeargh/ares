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
];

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
