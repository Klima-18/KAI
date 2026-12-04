import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export const CONFIG_DIR = path.join(os.homedir(), ".kai");
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");
export const HISTORY_PATH = path.join(CONFIG_DIR, "last_session.json");

export const DEFAULT_CONFIG = {
  provider: "gemini",
  providers: {
    gemini: {
      apiKey: "",
      model: "gemini-2.5-flash",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    },
    openai: {
      apiKey: "",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
    },
    ollama: {
      apiKey: "",
      model: "llama3.2",
      baseUrl: "http://localhost:11434",
    },
  },
};

export function loadConfig() {
  let fileConfig = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    } catch {
      fileConfig = {};
    }
  }

  return {
    provider: fileConfig.provider || DEFAULT_CONFIG.provider,
    providers: {
      gemini: { ...DEFAULT_CONFIG.providers.gemini, ...(fileConfig.providers?.gemini || {}) },
      openai: { ...DEFAULT_CONFIG.providers.openai, ...(fileConfig.providers?.openai || {}) },
      ollama: { ...DEFAULT_CONFIG.providers.ollama, ...(fileConfig.providers?.ollama || {}) },
    },
  };
}

export function saveConfig(config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
}

export function resolveApiKey(providerName, providerConfig) {
  if (providerConfig.apiKey) return providerConfig.apiKey;
  if (providerName === "gemini") {
    return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  }
  if (providerName === "openai") {
    return process.env.OPENAI_API_KEY || "";
  }
  return "";
}

export function maskSecret(secret) {
  if (!secret) return "(not set)";
  if (secret.length <= 8) return "****";
  return `${secret.slice(0, 4)}...${secret.slice(-4)}`;
}

export function loadLastSession() {
  if (!fs.existsSync(HISTORY_PATH)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function saveLastSession(messages) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  // Keep last 12 messages (6 turns) to stay fast and cheap
  const trimmed = messages.slice(-12);
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(trimmed, null, 2), "utf8");
}

export async function runSetupWizard() {
  const config = loadConfig();
  const rl = readline.createInterface({ input, output });

  try {
    console.log("\n\x1b[1;36mKAI Setup\x1b[0m — Configure your AI provider\n");
    console.log("  1) \x1b[1mGemini\x1b[0m  (Google AI Studio — free tier available)");
    console.log("  2) \x1b[1mOpenAI-compatible\x1b[0m  (OpenAI, OpenRouter, Groq, DeepSeek, LM Studio)");
    console.log("  3) \x1b[1mOllama\x1b[0m  (Local offline models)\n");

    const currentIdx = config.provider === "gemini" ? "1" : config.provider === "openai" ? "2" : "3";
    const choice = (await rl.question(`Choose provider [1-3] (default ${currentIdx}): `)).trim() || currentIdx;

    let providerName = "gemini";
    if (choice === "2" || choice.toLowerCase() === "openai") providerName = "openai";
    else if (choice === "3" || choice.toLowerCase() === "ollama") providerName = "ollama";

    config.provider = providerName;
    const pCfg = config.providers[providerName];

    if (providerName === "gemini") {
      console.log("\nGet a free Gemini API key at: https://aistudio.google.com/apikey");
      const currentKey = resolveApiKey("gemini", pCfg);
      const keyPrompt = currentKey ? `Gemini API key [${maskSecret(currentKey)}]: ` : "Gemini API key: ";
      const key = (await rl.question(keyPrompt)).trim();
      if (key) pCfg.apiKey = key;

      const model = (await rl.question(`Model [${pCfg.model}]: `)).trim();
      if (model) pCfg.model = model;
    } else if (providerName === "openai") {
      const baseUrl = (await rl.question(`Base URL [${pCfg.baseUrl}]: `)).trim();
      if (baseUrl) pCfg.baseUrl = baseUrl.replace(/\/+$/, "");

      const currentKey = resolveApiKey("openai", pCfg);
      const keyPrompt = currentKey ? `API key [${maskSecret(currentKey)}]: ` : "API key (leave blank if local): ";
      const key = (await rl.question(keyPrompt)).trim();
      if (key) pCfg.apiKey = key;

      const model = (await rl.question(`Model [${pCfg.model}]: `)).trim();
      if (model) pCfg.model = model;
    } else if (providerName === "ollama") {
      const baseUrl = (await rl.question(`Ollama URL [${pCfg.baseUrl}]: `)).trim();
      if (baseUrl) pCfg.baseUrl = baseUrl.replace(/\/+$/, "");

      const model = (await rl.question(`Model [${pCfg.model}]: `)).trim();
      if (model) pCfg.model = model;
    }

    saveConfig(config);
    console.log(`\n\x1b[32mSaved configuration to ${CONFIG_PATH}\x1b[0m`);
    console.log(`Active provider: \x1b[1m${config.provider}\x1b[0m (model: \x1b[1m${pCfg.model}\x1b[0m)`);
    console.log('\nTry it now:  \x1b[36mKAI; give me my ip\x1b[0m\n');
    return config;
  } finally {
    rl.close();
  }
}
