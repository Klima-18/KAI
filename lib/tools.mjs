import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";

export const TOOL_DEFINITIONS = [
  {
    name: "get_system_info",
    description:
      "Get live local system information: hostname, username, OS version, current working directory, CPU, RAM usage, and local IPv4/IPv6 network addresses.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "run_command",
    description:
      "Run a Windows PowerShell command to inspect the user's system (e.g., public IP via api.ipify.org, running processes, disk space, open ports, git status, installed tools, environment info). Prefer concise read-only commands.",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The PowerShell command to execute.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "read_file",
    description: "Read the contents of a local text file (resolved relative to the current directory).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the file to read.",
        },
        maxLines: {
          type: "integer",
          description: "Maximum number of lines to return (default 200, max 500).",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "list_directory",
    description: "List files and folders in a local directory (defaults to the current working directory).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Directory path to list (optional, defaults to current directory).",
        },
      },
      required: [],
    },
  },
];

// Patterns that indicate a command might modify files, processes, registry, or system state
const MUTATING_PATTERNS = [
  /\b(remove-item|rm|del|erase|rd|rmdir|ri)\b/i,
  /\b(set-item|set-content|add-content|out-file|new-item|ni|copy-item|cp|move-item|mv|rename-item|rni|clear-content|clear-item)\b/i,
  /\b(stop-process|kill|taskkill|stop-service|start-service|restart-service|restart-computer|stop-computer|shutdown)\b/i,
  /\b(set-executionpolicy|set-net|new-net|remove-net|disable-|enable-|uninstall-|install-)\b/i,
  /\b(format-|diskpart|bcdedit|net\s+user|net\s+localgroup|icacls|takeown|sc\s+(delete|config|stop))\b/i,
  /\breg\s+(add|delete|import)\b/i,
  /\b(invoke-expression|iex|start-process)\b/i,
  /\b(winget|choco|scoop|npm\s+install|pip\s+install|git\s+(push|reset|checkout|clean|rebase|commit))\b/i,
  /(^|[^2])>>?/,
];

function isPotentiallyMutating(command) {
  return MUTATING_PATTERNS.some((re) => re.test(command));
}

function getSystemInfo() {
  const ifaces = os.networkInterfaces();
  const network = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const entry of list || []) {
      if (entry.internal) continue;
      network.push({
        interface: name,
        family: entry.family,
        address: entry.address,
        mac: entry.mac,
      });
    }
  }

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpus = os.cpus() || [];

  return {
    hostname: os.hostname(),
    username: os.userInfo().username,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cwd: process.cwd(),
    uptimeHours: Number((os.uptime() / 3600).toFixed(2)),
    cpu: {
      model: cpus[0]?.model || "unknown",
      cores: cpus.length,
    },
    memory: {
      totalGB: Number((totalMem / 1024 ** 3).toFixed(2)),
      freeGB: Number((freeMem / 1024 ** 3).toFixed(2)),
      usedPercent: Math.round(((totalMem - freeMem) / totalMem) * 100),
    },
    network,
  };
}

function readLocalFile(filePath, maxLines = 200) {
  const resolved = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(resolved)) {
    return { error: `File not found: ${resolved}` };
  }
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    return { error: `Path is a directory, not a file: ${resolved}` };
  }
  const limit = Math.min(Math.max(1, Number(maxLines) || 200), 500);
  const content = fs.readFileSync(resolved, "utf8");
  const lines = content.split(/\r?\n/);
  const truncated = lines.length > limit;
  return {
    path: resolved,
    totalLines: lines.length,
    truncated,
    content: lines.slice(0, limit).join("\n"),
  };
}

function listLocalDirectory(dirPath = ".") {
  const resolved = path.resolve(process.cwd(), dirPath || ".");
  if (!fs.existsSync(resolved)) {
    return { error: `Directory not found: ${resolved}` };
  }
  const entries = fs.readdirSync(resolved, { withFileTypes: true }).slice(0, 150);
  return {
    path: resolved,
    entries: entries.map((e) => {
      let size = null;
      if (e.isFile()) {
        try {
          size = fs.statSync(path.join(resolved, e.name)).size;
        } catch {}
      }
      return {
        name: e.name,
        type: e.isDirectory() ? "dir" : "file",
        ...(size !== null ? { sizeBytes: size } : {}),
      };
    }),
  };
}

function execPowerShell(command) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { cwd: process.cwd(), timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const cap = (s) => (s && s.length > 10000 ? s.slice(0, 10000) + "\n...(truncated)" : s || "");
        resolve({
          exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
          stdout: cap(stdout.trim()),
          stderr: cap(stderr.trim()),
          ...(err && err.killed ? { error: "Command timed out after 15s." } : {}),
        });
      }
    );
  });
}

async function confirmCommand(command) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input, output });
  try {
    const ans = (
      await rl.question(`${YELLOW}[KAI tool]${RESET} Allow command: ${CYAN}${command}${RESET} [y/N]: `)
    )
      .trim()
      .toLowerCase();
    return ans === "y" || ans === "yes";
  } finally {
    rl.close();
  }
}

export async function executeTool(name, args = {}, { autoApprove = false } = {}) {
  const log = (msg) => {
    if (process.stderr.isTTY) {
      process.stderr.write(`${DIM}${CYAN}[KAI]${RESET} ${DIM}${msg}${RESET}\n`);
    }
  };

  if (name === "get_system_info") {
    log("Reading local system info...");
    return getSystemInfo();
  }

  if (name === "read_file") {
    log(`Reading file: ${args.path}`);
    return readLocalFile(args.path, args.maxLines);
  }

  if (name === "list_directory") {
    log(`Listing directory: ${args.path || "."}`);
    return listLocalDirectory(args.path);
  }

  if (name === "run_command") {
    const cmd = String(args.command || "").trim();
    if (!cmd) return { error: "Empty command." };

    if (!autoApprove && isPotentiallyMutating(cmd)) {
      const ok = await confirmCommand(cmd);
      if (!ok) {
        return {
          denied: true,
          message: "User declined to run this command. Provide the command as instructions instead.",
        };
      }
    } else {
      log(`Running: ${cmd}`);
    }
    return execPowerShell(cmd);
  }

  return { error: `Unknown tool: ${name}` };
}
