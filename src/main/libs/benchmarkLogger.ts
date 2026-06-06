import fs from 'fs';
import path from 'path';
import { app } from 'electron';

const LOG_DIR_NAME = 'benchmark-logs';

export interface BenchmarkLogEntry {
  index: number;
  question: string;
  answer: string;
  rawResponses: unknown[];
  inputTokens?: number;
  outputTokens?: number;
  generatedFiles: string[];
}

export class BenchmarkLogger {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.join(app.getPath('documents'), 'WaoClawAI', 'benchmark');
  }

  getLogDir(): string {
    return path.join(this.baseDir, LOG_DIR_NAME);
  }

  ensureDir(): void {
    const dir = this.getLogDir();
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  sanitizeFileName(text: string, maxLen = 40): string {
    const cleaned = text
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .replace(/\s+/g, '_')
      .trim();
    return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
  }

  writeLog(entry: BenchmarkLogEntry): string {
    this.ensureDir();

    const indexStr = String(entry.index + 1).padStart(3, '0');
    const fileName = `${indexStr}-${this.sanitizeFileName(entry.question)}.md`;
    const filePath = path.join(this.getLogDir(), fileName);

    let rawJson = '';
    try {
      rawJson = JSON.stringify(entry.rawResponses, null, 2);
    } catch {
      rawJson = String(entry.rawResponses);
    }

    const generatedFilesSection = entry.generatedFiles.length > 0
      ? `\n## 生成文件\n\n${entry.generatedFiles.map((f) => `- ${f}`).join('\n')}\n`
      : '';

    const tokensLine = (entry.inputTokens !== undefined || entry.outputTokens !== undefined)
      ? `\n> 输入 Tokens: ${entry.inputTokens ?? '-'} | 输出 Tokens: ${entry.outputTokens ?? '-'}\n`
      : '';

    const content = `# 第 ${entry.index + 1} 题

${tokensLine}
## 题目

${entry.question}

## 回答

${entry.answer}
${generatedFilesSection}
---

## 原始 OpenClaw 返回

\`\`\`json
${rawJson}
\`\`\`
`;

    fs.writeFileSync(filePath, content, 'utf-8');
    return filePath;
  }

  copyGeneratedFile(srcPath: string, destDir?: string): string | null {
    if (!fs.existsSync(srcPath)) return null;
    const targetDir = destDir || this.getLogDir();
    this.ensureDir();
    const fileName = path.basename(srcPath);
    const destPath = path.join(targetDir, fileName);
    try {
      fs.copyFileSync(srcPath, destPath);
      return destPath;
    } catch {
      return null;
    }
  }
}
