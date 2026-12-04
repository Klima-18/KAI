import { resolveApiKey } from "./config.mjs";
import { TOOL_DEFINITIONS, executeTool } from "./tools.mjs";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_TOOL_ROUNDS = 6;

async function fetchWithRetry(url, options, { maxRetries = 2, onRetry } = {}) {
  let lastRes;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastRes = await fetch(url, options);
    if (lastRes.ok || !RETRYABLE_STATUSES.has(lastRes.status) || attempt === maxRetries) {
      return lastRes;
    }
    const delayMs = 1200 * (attempt + 1);
    if (onRetry) onRetry(lastRes.status, attempt + 1, maxRetries);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return lastRes;
}

export function buildSystemPrompt({ enableTools = true } = {}) {
  const cwd = process.cwd();
  const shell = process.env.PSModulePath && !process.env.PROMPT ? "PowerShell" : "Windows Terminal (CMD/PowerShell)";
  const lines = [
    "You are KAI, a concise, accurate AI assistant running directly inside the user's Windows terminal.",
    `Environment: Windows (${shell}), current directory: ${cwd}.`,
    "Guidelines:",
    "- Give direct, actionable answers, explanations, and step-by-step instructions.",
    "- When providing commands, prefer copy-pasteable Windows commands (PowerShell or CMD as appropriate) inside fenced code blocks.",
    "- Keep formatting clean and scannable for a terminal (short paragraphs, bullet lists, code blocks).",
    "- Do not add filler intros like 'Sure! Here is...' — get straight to the answer.",
  ];
  if (enableTools) {
    lines.push(
      "- You HAVE direct access to tools (get_system_info, run_command, read_file, list_directory) to inspect the user's actual machine.",
      "- When the user asks about their own system (e.g., their IP address, disk space, processes, files, git status, specs, ports), USE your tools to look it up directly and report the real answer instead of saying you can't access their system.",
      "- For local IP or hardware specs, prefer get_system_info first. For public IP, you can also run `(Invoke-RestMethod -Uri 'https://api.ipify.org')` via run_command if helpful."
    );
  }
  return lines.join("\n");
}

export async function listModels({ providerName, providerConfig }) {
  if (providerName === "gemini") {
    const apiKey = resolveApiKey("gemini", providerConfig);
    if (!apiKey) throw new Error("Missing Gemini API key. Run `KAI; --setup`.");
    const baseUrl = (providerConfig.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) throw new Error(`Gemini API error (${res.status}): ${await res.text()}`);
    const data = await res.json();
    return (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""));
  }
  if (providerName === "openai") {
    const apiKey = resolveApiKey("openai", providerConfig);
    const baseUrl = (providerConfig.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    const res = await fetch(`${baseUrl}/models`, { headers });
    if (!res.ok) throw new Error(`OpenAI API error (${res.status}): ${await res.text()}`);
    const data = await res.json();
    return (data.data || []).map((m) => m.id).sort();
  }
  if (providerName === "ollama") {
    const baseUrl = (providerConfig.baseUrl || "http://localhost:11434").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/api/tags`);
    if (!res.ok) throw new Error(`Ollama error (${res.status}): ${await res.text()}`);
    const data = await res.json();
    return (data.models || []).map((m) => m.name);
  }
  throw new Error(`Unknown provider: "${providerName}".`);
}

function toGeminiTools() {
  const mapType = (t) => String(t || "string").toUpperCase();
  return [
    {
      functionDeclarations: TOOL_DEFINITIONS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: {
          type: "OBJECT",
          properties: Object.fromEntries(
            Object.entries(tool.parameters.properties || {}).map(([k, v]) => [
              k,
              { type: mapType(v.type), description: v.description },
            ])
          ),
          ...(tool.parameters.required?.length ? { required: tool.parameters.required } : {}),
        },
      })),
    },
  ];
}

function toOpenAITools() {
  return TOOL_DEFINITIONS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/**
 * Streams text chunks from the selected provider, executing tool calls automatically.
 */
export async function streamCompletion({
  providerName,
  providerConfig,
  messages,
  systemPrompt,
  enableTools = true,
  autoApprove = false,
  onChunk,
  onRetry,
  onToolStart,
  onToolDone,
}) {
  if (providerName === "gemini") {
    return streamGemini({
      providerConfig,
      messages,
      systemPrompt,
      enableTools,
      autoApprove,
      onChunk,
      onRetry,
      onToolStart,
      onToolDone,
    });
  }
  if (providerName === "openai") {
    return streamOpenAI({
      providerConfig,
      messages,
      systemPrompt,
      enableTools,
      autoApprove,
      onChunk,
      onRetry,
      onToolStart,
      onToolDone,
    });
  }
  if (providerName === "ollama") {
    return streamOllama({
      providerConfig,
      messages,
      systemPrompt,
      enableTools,
      autoApprove,
      onChunk,
      onToolStart,
      onToolDone,
    });
  }
  throw new Error(`Unknown provider: "${providerName}". Supported providers: gemini, openai, ollama.`);
}

async function streamGemini({
  providerConfig,
  messages,
  systemPrompt,
  enableTools,
  autoApprove,
  onChunk,
  onRetry,
  onToolStart,
  onToolDone,
}) {
  const apiKey = resolveApiKey("gemini", providerConfig);
  if (!apiKey) {
    throw new Error(
      "Missing Gemini API key. Run `KAI; --setup` or set the GEMINI_API_KEY environment variable."
    );
  }

  const baseUrl = (providerConfig.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const url = `${baseUrl}/models/${encodeURIComponent(providerConfig.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  let fullAssistantText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const body = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      ...(enableTools ? { tools: toGeminiTools() } : {}),
    };

    const res = await fetchWithRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      { onRetry }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      let detail = errText;
      try {
        detail = JSON.parse(errText)?.error?.message || errText;
      } catch {}
      throw new Error(`Gemini API error (${res.status}): ${detail}`);
    }

    const rawModelParts = [];
    const functionCalls = [];

    await consumeSSERaw(res.body, (dataStr) => {
      try {
        const parsed = JSON.parse(dataStr);
        const parts = parsed?.candidates?.[0]?.content?.parts;
        if (!Array.isArray(parts)) return;
        for (const part of parts) {
          rawModelParts.push(part);
          if (part.text) {
            fullAssistantText += part.text;
            onChunk(part.text);
          }
          if (part.functionCall) {
            functionCalls.push(part.functionCall);
          }
        }
      } catch {}
    });

    if (functionCalls.length === 0) {
      break;
    }

    if (onToolStart) onToolStart();
    contents.push({ role: "model", parts: rawModelParts });

    const responseParts = [];
    for (const fc of functionCalls) {
      const result = await executeTool(fc.name, fc.args || {}, { autoApprove });
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: { result },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
    if (onToolDone) onToolDone();
  }

  return fullAssistantText;
}

async function streamOpenAI({
  providerConfig,
  messages,
  systemPrompt,
  enableTools,
  autoApprove,
  onChunk,
  onRetry,
  onToolStart,
  onToolDone,
}) {
  const apiKey = resolveApiKey("openai", providerConfig);
  const baseUrl = (providerConfig.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(baseUrl);

  if (!apiKey && !isLocal) {
    throw new Error(
      "Missing OpenAI-compatible API key. Run `KAI; --setup` or set the OPENAI_API_KEY environment variable."
    );
  }

  const url = `${baseUrl}/chat/completions`;
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const convo = [{ role: "system", content: systemPrompt }, ...messages];
  let fullAssistantText = "";
  let useTools = enableTools;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const body = {
      model: providerConfig.model,
      stream: true,
      messages: convo,
      ...(useTools ? { tools: toOpenAITools() } : {}),
    };

    let res = await fetchWithRetry(
      url,
      { method: "POST", headers, body: JSON.stringify(body) },
      { onRetry }
    );

    if (!res.ok && res.status === 400 && useTools) {
      // Fallback if this OpenAI-compatible model/endpoint doesn't support tools
      useTools = false;
      const retryBody = { model: providerConfig.model, stream: true, messages: convo };
      res = await fetchWithRetry(
        url,
        { method: "POST", headers, body: JSON.stringify(retryBody) },
        { onRetry }
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      let detail = errText;
      try {
        detail = JSON.parse(errText)?.error?.message || errText;
      } catch {}
      throw new Error(`OpenAI API error (${res.status}): ${detail}`);
    }

    let roundText = "";
    const toolCallMap = new Map();

    await consumeSSERaw(res.body, (dataStr) => {
      if (dataStr === "[DONE]") return;
      try {
        const parsed = JSON.parse(dataStr);
        const delta = parsed?.choices?.[0]?.delta;
        if (!delta) return;
        if (delta.content) {
          roundText += delta.content;
          fullAssistantText += delta.content;
          onChunk(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallMap.has(idx)) {
              toolCallMap.set(idx, {
                id: tc.id || `call_${idx}`,
                type: "function",
                function: { name: "", arguments: "" },
              });
            }
            const entry = toolCallMap.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.function.name += tc.function.name;
            if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
          }
        }
      } catch {}
    });

    const toolCalls = [...toolCallMap.values()];
    if (toolCalls.length === 0) {
      break;
    }

    if (onToolStart) onToolStart();
    convo.push({
      role: "assistant",
      content: roundText || null,
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      let parsedArgs = {};
      try {
        parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {}
      const result = await executeTool(tc.function.name, parsedArgs, { autoApprove });
      convo.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(result),
      });
    }
    if (onToolDone) onToolDone();
  }

  return fullAssistantText;
}

async function streamOllama({
  providerConfig,
  messages,
  systemPrompt,
  enableTools,
  autoApprove,
  onChunk,
  onToolStart,
  onToolDone,
}) {
  const baseUrl = (providerConfig.baseUrl || "http://localhost:11434").replace(/\/+$/, "");
  const url = `${baseUrl}/api/chat`;

  const convo = [{ role: "system", content: systemPrompt }, ...messages];
  let fullAssistantText = "";
  let useTools = enableTools;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: providerConfig.model,
          stream: true,
          messages: convo,
          ...(useTools ? { tools: toOpenAITools() } : {}),
        }),
      });
    } catch (err) {
      throw new Error(
        `Could not connect to Ollama at ${baseUrl}. Make sure Ollama is running (\`ollama serve\`). (${err.message})`
      );
    }

    if (!res.ok && res.status === 400 && useTools) {
      useTools = false;
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: providerConfig.model,
          stream: true,
          messages: convo,
        }),
      });
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Ollama error (${res.status}): ${errText}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let roundText = "";
    const toolCalls = [];

    const processLine = (line) => {
      if (!line.trim()) return;
      try {
        const parsed = JSON.parse(line);
        const token = parsed?.message?.content || "";
        if (token) {
          roundText += token;
          fullAssistantText += token;
          onChunk(token);
        }
        if (Array.isArray(parsed?.message?.tool_calls)) {
          toolCalls.push(...parsed.message.tool_calls);
        }
      } catch {}
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    }
    if (buffer.trim()) processLine(buffer);

    if (toolCalls.length === 0) {
      break;
    }

    if (onToolStart) onToolStart();
    convo.push({ role: "assistant", content: roundText, tool_calls: toolCalls });
    for (const tc of toolCalls) {
      const fn = tc.function || {};
      const result = await executeTool(fn.name, fn.arguments || {}, { autoApprove });
      convo.push({ role: "tool", content: JSON.stringify(result) });
    }
    if (onToolDone) onToolDone();
  }

  return fullAssistantText;
}

async function consumeSSERaw(body, onData) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr) continue;
      onData(dataStr);
    }
  }
}
