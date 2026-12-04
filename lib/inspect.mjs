import fs from "node:fs";
import path from "node:path";

const BINARY_EXTENSIONS = new Set([
  ".exe", ".dll", ".sys", ".msi", ".bin", ".dat",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svgz",
  ".mp3", ".wav", ".flac", ".ogg", ".mp4", ".mkv", ".avi", ".mov",
  ".zip", ".rar", ".7z", ".tar", ".gz", ".xz", ".iso",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".ttf", ".otf", ".woff", ".woff2", ".db", ".sqlite",
]);

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function looksBinary(buf) {
  const len = Math.min(buf.length, 4096);
  let nonText = 0;
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 14 && b < 32)) nonText++;
  }
  return len > 0 && nonText / len > 0.2;
}

export function buildInspectPrompt(rawPath) {
  const targetPath = path.resolve(rawPath);
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Target path does not exist: ${targetPath}`);
  }

  const stat = fs.statSync(targetPath);

  if (stat.isDirectory()) {
    let entries = [];
    try {
      entries = fs.readdirSync(targetPath, { withFileTypes: true });
    } catch (err) {
      return {
        targetPath,
        kind: "folder",
        prompt: `The user right-clicked on the folder "${targetPath}" and chose "Ask KAI", but reading its contents failed (${err.message}). Explain what this folder likely is based on its path and suggest how to inspect it.`,
      };
    }

    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    const files = entries.filter((e) => e.isFile()).map((e) => {
      let size = "";
      try {
        size = ` (${formatBytes(fs.statSync(path.join(targetPath, e.name)).size)})`;
      } catch {}
      return `${e.name}${size}`;
    });

    const summary = [
      `Target: Folder "${targetPath}"`,
      `Modified: ${stat.mtime.toISOString()}`,
      `Total items: ${entries.length} (${dirs.length} folders, ${files.length} files)`,
      dirs.length ? `Subfolders (up to 40): ${dirs.slice(0, 40).join(", ")}` : "Subfolders: none",
      files.length ? `Files (up to 60): ${files.slice(0, 60).join(", ")}` : "Files: none",
    ].join("\n");

    return {
      targetPath,
      kind: "folder",
      prompt: [
        "The user right-clicked on this Windows folder and selected 'Ask KAI'.",
        "Give a concise, helpful overview of what this folder is, what's inside it (grouping by purpose/type if relevant), and any useful notes or common actions the user might want to do.",
        "",
        summary,
      ].join("\n"),
    };
  }

  // Regular file
  const ext = path.extname(targetPath).toLowerCase();
  const meta = [
    `Target: File "${targetPath}"`,
    `Extension: ${ext || "(none)"}`,
    `Size: ${formatBytes(stat.size)} (${stat.size} bytes)`,
    `Created: ${stat.birthtime.toISOString()}`,
    `Modified: ${stat.mtime.toISOString()}`,
  ];

  let previewSection = "";
  if (stat.size === 0) {
    previewSection = "Content: (empty file)";
  } else if (BINARY_EXTENSIONS.has(ext)) {
    previewSection = "Content: Binary file (not shown as text).";
  } else {
    try {
      const fd = fs.openSync(targetPath, "r");
      const sampleBuf = Buffer.alloc(Math.min(stat.size, 16384));
      fs.readSync(fd, sampleBuf, 0, sampleBuf.length, 0);
      fs.closeSync(fd);

      if (looksBinary(sampleBuf)) {
        previewSection = "Content: Binary file (detected non-text bytes).";
      } else {
        const text = sampleBuf.toString("utf8");
        const lines = text.split(/\r?\n/);
        const clipped = lines.slice(0, 120).join("\n");
        const more = stat.size > sampleBuf.length || lines.length > 120 ? "\n...(truncated)" : "";
        previewSection = `Content preview:\n\`\`\`\n${clipped}${more}\n\`\`\``;
      }
    } catch (err) {
      previewSection = `Content: (could not read: ${err.message})`;
    }
  }

  return {
    targetPath,
    kind: "file",
    prompt: [
      "The user right-clicked on this Windows file and selected 'Ask KAI'.",
      "Give a concise, helpful explanation of what this file is, what it does or contains, and any important details or how to open/use it.",
      "",
      ...meta,
      "",
      previewSection,
    ].join("\n"),
  };
}
