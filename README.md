# KAI — Terminal AI Assistant

Ask questions and get streamed answers, live system info, and instructions directly in **CMD** or **PowerShell** by typing:

```text
KAI; <your prompt>
```

Supports **Google Gemini**, **OpenAI-compatible APIs** (OpenAI, OpenRouter, Groq, DeepSeek, LM Studio), and **Ollama** (local offline models) with zero external dependencies (pure Node.js).

## Built-In System Tools

KAI can read your system directly when you ask about it:
- `get_system_info` — Local IP addresses, hostname, CPU, RAM, OS, current folder.
- `run_command` — Runs read-only PowerShell inspection commands automatically; asks `[y/N]` confirmation before any potentially modifying command (use `-y` to auto-approve, or `--no-tools` to disable tools).
- `read_file` & `list_directory` — Inspects local files and folders.

## First-Time Setup

Run the interactive wizard to choose your provider and enter your API key (or Ollama model):

```text
KAI; --setup
```

Config is stored in `%USERPROFILE%\.kai\config.json`.

## Usage

```text
KAI; give me my ip
KAI; what is using port 8080 right now?
KAI; -c how do I kill it?
KAI; --chat
KAI; --config
KAI; --models
KAI; --provider ollama
KAI; --model gemini-2.5-flash
KAI; -p gemini how do I zip a folder in PowerShell?
ipconfig | KAI; what is my local IPv4 address?
```

## Windows Context Menu ("Ask KAI")

Right-click any **file**, **folder**, or **folder/Desktop background** (on Windows 11: **Shift + Right-click** or **Show more options**) and click **Ask KAI**.
It opens CMD in that location, inspects the clicked item, explains what it is, and keeps the terminal open so you can ask follow-up questions with `KAI; -c <question>`.

## Reinstall / Uninstall Global Hooks

- Install: `powershell -ExecutionPolicy Bypass -File .\setup\install.ps1`
- Uninstall: `powershell -ExecutionPolicy Bypass -File .\setup\uninstall.ps1`
