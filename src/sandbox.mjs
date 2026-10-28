import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { isSensitivePath } from "./evidence.mjs";

// Throwaway copies and command execution for verified and benchmarked modes.
// Repository code only ever runs inside a disposable copy, with a scrubbed
// environment, and inside a container unless the user explicitly opts out.

const COPY_SKIP = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "target",
  "dist",
  "build",
  ".next",
  "coverage",
]);

const SAFE_ENV_KEYS = ["PATH", "LANG", "LC_ALL", "TZ", "SHELL", "TMPDIR"];

const SECRET_PATTERNS = [
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /((?:token|secret|password|api[_-]?key)\s*[=:]\s*)\S+/gi,
];

export function dockerAvailable() {
  const probe = spawnSync(
    "docker",
    ["info", "--format", "{{.ServerVersion}}"],
    {
      encoding: "utf-8",
      timeout: 10000,
    },
  );
  return probe.status === 0;
}

export function gitHead(repoPath) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoPath,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Create a disposable copy of the repository. Git repos are cloned at HEAD
 * so the copy has history for diffs; uncommitted changes are not included.
 * Secret-bearing files are removed from the copy either way.
 */
export function createThrowawayCopy(repoPath, label = "ares") {
  const root = mkdtempSync(join(tmpdir(), `${label}-`));
  const workdir = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const commit = gitHead(repoPath);

  if (commit) {
    execFileSync(
      "git",
      ["clone", "--quiet", "--no-hardlinks", "--local", repoPath, workdir],
      { stdio: "ignore" },
    );
    execFileSync("git", ["checkout", "--quiet", "--detach", commit], {
      cwd: workdir,
      stdio: "ignore",
    });
  } else {
    cpSync(repoPath, workdir, {
      recursive: true,
      filter: (source) => {
        const rel = relative(repoPath, source);
        if (!rel) return true;
        return !rel.split(/[\\/]/).some((part) => COPY_SKIP.has(part));
      },
    });
  }

  removeSensitiveFiles(workdir);

  return {
    root,
    workdir,
    home,
    commit,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function removeSensitiveFiles(workdir) {
  const listed = spawnSync("git", ["ls-files"], {
    cwd: workdir,
    encoding: "utf-8",
  });
  const files =
    listed.status === 0 ? listed.stdout.split("\n").filter(Boolean) : [];
  for (const file of files) {
    // Example env files carry no secrets and setup often copies them.
    if (/(^|\/)\.env\.(example|sample|template)$/.test(file)) continue;
    if (isSensitivePath(file)) rmSync(join(workdir, file), { force: true });
  }
}

export function scrubbedEnv(home, passEnv = []) {
  const env = { HOME: home, CI: "1", TERM: "dumb", NO_COLOR: "1" };
  for (const key of [...SAFE_ENV_KEYS, ...passEnv]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/**
 * Run one command in the throwaway copy.
 * sandbox: "docker" (default when available) or "host" (explicit opt-in).
 * network: false runs the container with --network none.
 */
export function runInSandbox(copy, command, options = {}) {
  const {
    sandbox = "docker",
    image = "node:22-bookworm",
    network = true,
    timeoutMs = 600000,
    passEnv = [],
  } = options;
  const started = Date.now();
  let run;

  if (sandbox === "docker") {
    const args = [
      "run",
      "--rm",
      "--cpus",
      "2",
      "--memory",
      "4g",
      "--pids-limit",
      "512",
      "--security-opt",
      "no-new-privileges",
      // Match the host user so the throwaway copy stays removable.
      ...(typeof process.getuid === "function"
        ? ["--user", `${process.getuid()}:${process.getgid()}`]
        : []),
      "-e",
      "CI=1",
      "-e",
      "HOME=/tmp/home",
      ...passEnv.flatMap((key) => ["-e", key]),
      ...(network ? [] : ["--network", "none"]),
      "-v",
      `${copy.workdir}:/work`,
      "-w",
      "/work",
      image,
      "sh",
      "-c",
      `mkdir -p /tmp/home && ${command}`,
    ];
    run = spawnSync("docker", args, {
      encoding: "utf-8",
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      env: scrubbedEnv(copy.home, passEnv),
    });
  } else if (sandbox === "host") {
    run = spawnSync(command, {
      shell: true,
      cwd: copy.workdir,
      encoding: "utf-8",
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      env: scrubbedEnv(copy.home, passEnv),
    });
  } else {
    throw new Error(`Unknown sandbox "${sandbox}"`);
  }

  const output = `${run.stdout || ""}${run.stderr || ""}`;
  return {
    command,
    exitCode: run.status,
    ok: run.status === 0,
    timedOut: run.error?.code === "ETIMEDOUT" || run.signal === "SIGTERM",
    durationMs: Date.now() - started,
    network,
    outputTail: redact(tail(output, 40)),
  };
}

export function redact(text) {
  return SECRET_PATTERNS.reduce(
    (current, pattern) =>
      current.replace(pattern, (match, prefix) =>
        typeof prefix === "string" && match.startsWith(prefix)
          ? `${prefix}[REDACTED]`
          : "[REDACTED]",
      ),
    text,
  );
}

function tail(text, lines) {
  return text.split("\n").slice(-lines).join("\n").trim();
}

export function resolveSandbox(requested) {
  if (requested === "host") return "host";
  if (requested && requested !== "docker") {
    throw new Error(`--sandbox must be docker or host, got "${requested}"`);
  }
  if (!dockerAvailable()) {
    throw new Error(
      "Docker is not available. Start Docker, or pass --sandbox host to run in a scrubbed host process (not isolated).",
    );
  }
  return "docker";
}

export function pathExists(copy, file) {
  return existsSync(join(copy.workdir, file));
}
