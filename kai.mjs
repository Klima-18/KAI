#!/usr/bin/env node
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  CONFIG_PATH,
  loadConfig,
  saveConfig,
  resolveApiKey,
  maskSecret,
  loadLastSession,
  saveLastSession,
  runSetupWizard,
} from "./lib/config.mjs";
import { buildSystemPrompt, listModels, streamCompletion } from "./lib/providers.mjs";
import { buildInspectPrompt } from "./lib/inspect.mjs";
import { createSpinner, createStreamRenderer } from "./lib/render.mjs";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";

function printHelp() {
  console.log(`
${BOLD}${CYAN}KAI${RESET} — Terminal AI assistant with live system reading (Gemini, OpenAI-compatible, Ollama)

${BOLD}Usage:${RESET}
  KAI; <your prompt>                  Ask anything (can read your system directly)
  KAI; -c <follow-up>                 Continue the previous prompt/answer
  KAI; --chat                         Start an interactive multi-turn chat
  KAI; --inspect <file-or-folder>     Inspect a file or folder and explain it
  <command> | KAI; <prompt>           Pipe command output or files into KAI

${BOLD}Configuration:${RESET}
  KAI; --setup                        Interactive setup wizard (provider, API key, model)
  KAI; --config                       Show current configuration
  KAI; --provider <gemini|openai|ollama>   Set default provider
  KAI; --model <model-name>           Set default model for active provider
  KAI; --models                       List available models for active provider

${BOLD}One-off options (before prompt):${RESET}
  KAI; -p ollama <prompt>             Use a specific provider for this query
  KAI; -m gemini-2.5-flash <prompt>   Use a specific model for this query
  KAI; --no-tools <prompt>            Disable system-reading tools for this query
  KAI; -y <prompt>                    Auto-approve any command tool calls

${BOLD}Examples:${RESET}
  KAI; give me my ip
  KAI; what is using port 8080 right now?
  KAI; -c how do I kill that process?
  KAI; summarize the files in this folder
  ipconfig | KAI; explain my network adapters
`);
}

function printConfig(config) {
  console.log(`\n${BOLD}${CYAN}KAI Configuration${RESET} (${DIM}${CONFIG_PATH}${RESET})\n`);
  console.log(`  Active provider: ${BOLD}${GREEN}${config.provider}${RESET}\n`);
  for (const [name, pCfg] of Object.entries(config.providers)) {
    const active = name === config.provider ? `${GREEN}*${RESET} ` : "  ";
    const resolvedKey = resolveApiKey(name, pCfg);
    const keyInfo = name === "ollama" ? "(not required)" : maskSecret(resolvedKey);
    console.log(`${active}${BOLD}${name}${RESET}`);
    console.log(`    Model:    ${pCfg.model}`);
    console.log(`    Base URL: ${pCfg.baseUrl}`);
    console.log(`    API Key:  ${keyInfo}\n`);
  }
}

async function readPipedStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("").trim();
}

/**
 * Parses leading flags from a raw command line string (used by PowerShell PSReadLine hook)
 * while keeping the prompt text intact with all original punctuation.
 */
function parseRawLine(rawLine) {
  let rest = rawLine.trim();
  const tokens = [];
  const valueFlags = new Set(["--provider", "-p", "--model", "-m", "--inspect"]);
  const boolFlags = new Set([
    "--help",
    "-h",
    "--setup",
    "--config",
    "--models",
    "--chat",
    "-c",
    "--continue",
    "--no-tools",
    "-y",
    "--yes",
    "--",
  ]);

  while (rest.length > 0) {
    const match = rest.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    if (!match) break;
    const tok = match[1];
    const after = (match[2] || "").trimStart();

    if (tok === "--") {
      if (after) tokens.push("--", after);
      rest = "";
      break;
    } else if (boolFlags.has(tok)) {
      tokens.push(tok);
      rest = after;
    } else if (valueFlags.has(tok) && after) {
      const valMatch = after.match(/^(\S+)(?:\s+([\s\S]*))?$/);
      if (valMatch) {
        tokens.push(tok, valMatch[1]);
        rest = (valMatch[2] || "").trimStart();
      } else {
        break;
      }
    } else {
      tokens.push(rest);
      rest = "";
      break;
    }
  }
  return tokens;
}

function parseArgs(rawArgv) {
  let argv = rawArgv;
  if (argv[0] === "--line") {
    argv = parseRawLine(argv.slice(1).join(" "));
  }

  const opts = {
    help: false,
    setup: false,
    showConfig: false,
    listModels: false,
    chat: false,
    continueLast: false,
    enableTools: true,
    autoApprove: false,
    setProvider: null,
    setModel: null,
    overrideProvider: null,
    overrideModel: null,
    inspectPath: null,
    promptWords: [],
  };

  let i = 0;
  let parsingFlags = true;

  while (i < argv.length) {
    const arg = argv[i];
    if (parsingFlags && arg.startsWith("-")) {
      if (arg === "--help" || arg === "-h") {
        opts.help = true;
      } else if (arg === "--setup") {
        opts.setup = true;
      } else if (arg === "--config") {
        opts.showConfig = true;
      } else if (arg === "--models") {
        opts.listModels = true;
      } else if (arg === "--chat") {
        opts.chat = true;
      } else if (arg === "-c" || arg === "--continue") {
        opts.continueLast = true;
      } else if (arg === "--no-tools") {
        opts.enableTools = false;
      } else if (arg === "-y" || arg === "--yes") {
        opts.autoApprove = true;
      } else if (arg === "--provider" && argv[i + 1]) {
        opts.setProvider = argv[++i].toLowerCase();
      } else if (arg === "-p" && argv[i + 1]) {
        opts.overrideProvider = argv[++i].toLowerCase();
      } else if (arg === "--model" && argv[i + 1]) {
        opts.setModel = argv[++i];
      } else if (arg === "-m" && argv[i + 1]) {
        opts.overrideModel = argv[++i];
      } else if (arg === "--inspect" && argv[i + 1]) {
        opts.inspectPath = argv[++i];
      } else if (arg === "--") {
        parsingFlags = false;
      } else {
        parsingFlags = false;
        opts.promptWords.push(arg);
      }
    } else {
      parsingFlags = false;
      opts.promptWords.push(arg);
    }
    i++;
  }

  return opts;
}

async function runQuery({ providerName, providerConfig, messages, enableTools = true, autoApprove = false }) {
  const defaultLabel = `KAI (${providerName}/${providerConfig.model})`;
  const spinner = createSpinner(defaultLabel);
  const renderer = createStreamRenderer();
  let spinnerRunning = true;

  spinner.start();
  try {
    const fullText = await streamCompletion({
      providerName,
      providerConfig,
      messages,
      systemPrompt: buildSystemPrompt({ enableTools }),
      enableTools,
      autoApprove,
      onRetry(status, attempt, maxRetries) {
        spinner.setLabel(`Model busy (${status}), retrying ${attempt}/${maxRetries}`);
      },
      onToolStart() {
        if (spinnerRunning) {
          spinner.stop();
          spinnerRunning = false;
        }
      },
      onToolDone() {
        spinner.setLabel(defaultLabel);
        spinner.start();
        spinnerRunning = true;
      },
      onChunk(chunk) {
        if (spinnerRunning) {
          spinner.stop();
          spinnerRunning = false;
        }
        renderer.write(chunk);
      },
    });
    if (spinnerRunning) spinner.stop();
    renderer.end();
    return fullText;
  } catch (err) {
    if (spinnerRunning) spinner.stop();
    throw err;
  }
}

async function runChatLoop(providerName, providerConfig, { enableTools, autoApprove }) {
  console.log(
    `\n${BOLD}${CYAN}KAI Interactive Chat${RESET} ${DIM}(${providerName} / ${providerConfig.model})${RESET}`
  );
  console.log(`${DIM}Type 'exit' or 'quit' to leave, or '/clear' to reset conversation.${RESET}\n`);

  const rl = readline.createInterface({ input, output });
  let messages = [];

  try {
    while (true) {
      const line = (await rl.question(`${BOLD}${CYAN}KAI>${RESET} `)).trim();
      if (!line) continue;
      if (line.toLowerCase() === "exit" || line.toLowerCase() === "quit") break;
      if (line === "/clear") {
        messages = [];
        console.log(`${DIM}Conversation cleared.${RESET}\n`);
        continue;
      }

      messages.push({ role: "user", content: line });
      console.log("");
      try {
        const reply = await runQuery({ providerName, providerConfig, messages, enableTools, autoApprove });
        messages.push({ role: "assistant", content: reply });
        saveLastSession(messages);
      } catch (err) {
        messages.pop();
        console.error(`${RED}Error:${RESET} ${err.message}`);
      }
      console.log("");
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.setup) {
    await runSetupWizard();
    return;
  }

  if (opts.setProvider) {
    if (!config.providers[opts.setProvider]) {
      console.error(`${RED}Error:${RESET} Unknown provider "${opts.setProvider}". Use: gemini, openai, or ollama.`);
      process.exitCode = 1;
      return;
    }
    config.provider = opts.setProvider;
    saveConfig(config);
    console.log(`${GREEN}Default provider set to:${RESET} ${BOLD}${config.provider}${RESET} (model: ${config.providers[config.provider].model})`);
    if (opts.promptWords.length === 0) return;
  }

  if (opts.setModel) {
    const targetProvider = opts.overrideProvider || config.provider;
    if (!config.providers[targetProvider]) {
      console.error(`${RED}Error:${RESET} Unknown provider "${targetProvider}".`);
      process.exitCode = 1;
      return;
    }
    config.providers[targetProvider].model = opts.setModel;
    saveConfig(config);
    console.log(`${GREEN}Default model for ${targetProvider} set to:${RESET} ${BOLD}${opts.setModel}${RESET}`);
    if (opts.promptWords.length === 0) return;
  }

  if (opts.showConfig) {
    printConfig(config);
    return;
  }

  const providerName = opts.overrideProvider || config.provider;
  if (!config.providers[providerName]) {
    console.error(`${RED}Error:${RESET} Unknown provider "${providerName}". Use: gemini, openai, or ollama.`);
    process.exitCode = 1;
    return;
  }

  const providerConfig = {
    ...config.providers[providerName],
    ...(opts.overrideModel ? { model: opts.overrideModel } : {}),
  };

  if (opts.listModels) {
    try {
      const models = await listModels({ providerName, providerConfig });
      console.log(`\n${BOLD}${CYAN}Available ${providerName} models:${RESET}\n`);
      for (const m of models) {
        const mark = m === providerConfig.model ? `${GREEN}*${RESET} ` : "  ";
        console.log(`${mark}${m}`);
      }
      console.log(`\n${DIM}Switch model with: KAI; --model <name>${RESET}\n`);
    } catch (err) {
      console.error(`${RED}Error:${RESET} ${err.message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (opts.inspectPath) {
    try {
      const info = buildInspectPrompt(opts.inspectPath);
      console.log(`\n${BOLD}${CYAN}Ask KAI${RESET} ${DIM}— ${info.targetPath}${RESET}\n`);
      const messages = [{ role: "user", content: info.prompt }];
      const reply = await runQuery({
        providerName,
        providerConfig,
        messages,
        enableTools: opts.enableTools,
        autoApprove: opts.autoApprove,
      });
      messages.push({ role: "assistant", content: reply });
      saveLastSession(messages);
      console.log(`\n${DIM}Tip: Ask a follow-up right here with: KAI; -c <question>${RESET}\n`);
    } catch (err) {
      console.error(`\n${RED}Error:${RESET} ${err.message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (opts.chat) {
    await runChatLoop(providerName, providerConfig, {
      enableTools: opts.enableTools,
      autoApprove: opts.autoApprove,
    });
    return;
  }

  const piped = await readPipedStdin();
  const promptText = opts.promptWords.join(" ").trim();

  if (!promptText && !piped) {
    printHelp();
    const key = resolveApiKey(providerName, providerConfig);
    if (providerName !== "ollama" && !key) {
      console.log(`${YELLOW}Tip:${RESET} Run ${BOLD}KAI; --setup${RESET} to configure your API key or switch to Ollama.\n`);
    }
    return;
  }

  let userContent = promptText;
  if (piped) {
    userContent = promptText
      ? `${promptText}\n\n--- Stdin input ---\n${piped}`
      : `Explain or analyze the following input:\n\n${piped}`;
  }

  const messages = opts.continueLast ? loadLastSession() : [];
  messages.push({ role: "user", content: userContent });

  try {
    const reply = await runQuery({
      providerName,
      providerConfig,
      messages,
      enableTools: opts.enableTools,
      autoApprove: opts.autoApprove,
    });
    messages.push({ role: "assistant", content: reply });
    saveLastSession(messages);
  } catch (err) {
    console.error(`\n${RED}Error:${RESET} ${err.message}`);
    if (/Missing .* API key/i.test(err.message)) {
      console.error(`${DIM}Run 'KAI; --setup' to configure a provider, or 'KAI; --provider ollama' for local models.${RESET}`);
    }
    process.exitCode = 1;
  }
}

main();
