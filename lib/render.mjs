const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";
const MAGENTA = "\x1b[35m";
const CODE_BG = "\x1b[93m";

export function createSpinner(label = "Thinking") {
  if (!process.stdout.isTTY) {
    return { start() {}, setLabel() {}, stop() {} };
  }
  const frames = ["|", "/", "-", "\\"];
  let idx = 0;
  let timer = null;
  let currentLabel = label;

  return {
    start() {
      process.stdout.write(`${DIM}${CYAN}${frames[0]} ${currentLabel}...${RESET}`);
      timer = setInterval(() => {
        idx = (idx + 1) % frames.length;
        process.stdout.write(`\r\x1b[2K${DIM}${CYAN}${frames[idx]} ${currentLabel}...${RESET}`);
      }, 90);
    },
    setLabel(nextLabel) {
      currentLabel = nextLabel;
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
        process.stdout.write("\r\x1b[2K");
      }
    },
  };
}

/**
 * Line-buffered streaming Markdown renderer for terminal output.
 * Streams cleanly when stdout is a TTY; outputs raw text when piped.
 */
export function createStreamRenderer() {
  const isTTY = Boolean(process.stdout.isTTY);
  let lineBuffer = "";
  let inCodeBlock = false;
  let codeLang = "";

  function formatInline(text) {
    // Inline code `...`
    let out = text.replace(/`([^`]+)`/g, (_, code) => `${CODE_BG}${code}${RESET}`);
    // Bold **...**
    out = out.replace(/\*\*([^*]+)\*\*/g, (_, b) => `${BOLD}${b}${RESET}`);
    return out;
  }

  function renderLine(line) {
    if (!isTTY) {
      process.stdout.write(line + "\n");
      return;
    }

    const fenceMatch = line.match(/^\s*```(.*)$/);
    if (fenceMatch) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = fenceMatch[1].trim();
        const label = codeLang ? ` ${codeLang} ` : "";
        process.stdout.write(`${DIM}${CYAN}---${label}${"-".repeat(Math.max(0, 40 - label.length))}${RESET}\n`);
      } else {
        inCodeBlock = false;
        codeLang = "";
        process.stdout.write(`${DIM}${CYAN}${"-".repeat(43)}${RESET}\n`);
      }
      return;
    }

    if (inCodeBlock) {
      process.stdout.write(`  ${GREEN}${line}${RESET}\n`);
      return;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      process.stdout.write(`${BOLD}${CYAN}${headingMatch[2]}${RESET}\n`);
      return;
    }

    // Bullet lists
    const bulletMatch = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (bulletMatch) {
      process.stdout.write(`${bulletMatch[1]}${MAGENTA}*${RESET} ${formatInline(bulletMatch[2])}\n`);
      return;
    }

    // Numbered lists
    const numMatch = line.match(/^(\s*)(\d+\.)\s+(.*)$/);
    if (numMatch) {
      process.stdout.write(`${numMatch[1]}${YELLOW}${numMatch[2]}${RESET} ${formatInline(numMatch[3])}\n`);
      return;
    }

    process.stdout.write(formatInline(line) + "\n");
  }

  return {
    write(chunk) {
      if (!isTTY) {
        process.stdout.write(chunk);
        return;
      }
      lineBuffer += chunk;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        renderLine(line);
      }
    },
    end() {
      if (isTTY && lineBuffer.length > 0) {
        renderLine(lineBuffer);
        lineBuffer = "";
      } else if (!isTTY) {
        process.stdout.write("\n");
      }
    },
  };
}
