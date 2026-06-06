import fs from 'fs';
import path from 'path';
import { app, BrowserWindow } from 'electron';
import type { CoworkRuntime, PermissionRequest } from './agentEngine/types';
import type { CoworkMessageMetadata } from '../coworkStore';
import type { CoworkStore } from '../coworkStore';
import { BenchmarkLogger } from './benchmarkLogger';
import { consumeLatestUsage } from './openclawTokenProxy';

const IPC_CHANNEL_SELECT_SESSION = 'cowork:selectSession';

const BENCHMARK_QUESTIONS_FILE = 'Untitled.md';
const BENCHMARK_RESULTS_FILE = 'benchmark-results.json';
const BENCHMARK_PROGRESS_FILE = 'benchmark-progress.json';
const BENCHMARK_SYSTEM_PROMPT = 'You are running a benchmark. Answer each question directly. Keep responses concise.';
const TIMEOUT_PER_QUESTION_MS = 600_000;
const DELAY_BETWEEN_QUESTIONS_MS = 1000;

interface QuestionResult {
  index: number;
  question: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  success: boolean;
  error?: string;
  durationMs?: number;
}

const sendToAllWindows = (channel: string, data: unknown): void => {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, data);
    } catch { /* ignore */ }
  }
};

const activateSession = (sessionId: string): void => {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(IPC_CHANNEL_SELECT_SESSION, sessionId);
      console.log(`[Benchmark] Activated session: ${sessionId}`);
    } catch (error) {
      console.error(`[Benchmark] Failed to activate session ${sessionId}:`, error);
    }
  }
};

function shuffleArray<T>(arr: T[]): T[] {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export class BenchmarkRunner {
  private runtime: CoworkRuntime;
  private store: CoworkStore;
  private results: QuestionResult[] = [];
  private abortRequested = false;
  private outputDir: string;
  private logger: BenchmarkLogger;
  private currentRawResponses: unknown[] = [];
  private currentAssistantContent = '';
  private currentGeneratedFiles: string[] = [];
  private totalInputTokens = 0;
  private totalOutputTokens = 0;

  constructor(runtime: CoworkRuntime, store: CoworkStore, outputDir?: string) {
    this.runtime = runtime;
    this.store = store;
    this.outputDir = outputDir || path.join(app.getPath('documents'), 'WaoClawAI', 'benchmark');
    this.logger = new BenchmarkLogger(this.outputDir);
  }

  requestAbort(): void {
    this.abortRequested = true;
  }

  async run(): Promise<void> {
    console.log('[Benchmark] ===== STARTING BENCHMARK =====');
    this.logger.ensureDir();
    this.results = [];
    this.totalInputTokens = 0;
    this.totalOutputTokens = 0;
    try { fs.unlinkSync(path.join(this.outputDir, BENCHMARK_PROGRESS_FILE)); } catch { /* ignore */ }
    sendToAllWindows('benchmark:status', { phase: 'started', logDir: this.logger.getLogDir() });
    const startTime = Date.now();

    const questions = this.findAndParseQuestions();
    if (questions.length === 0) {
      console.error('[Benchmark] No questions found in any search path');
      sendToAllWindows('benchmark:status', { phase: 'error', message: 'No questions found' });
      return;
    }

    const shuffled = shuffleArray(questions);
    console.log(`[Benchmark] Loaded ${shuffled.length} questions, shuffled`);

    for (let i = 0; i < shuffled.length; i++) {
      if (this.abortRequested) {
        console.log('[Benchmark] Abort requested, stopping');
        sendToAllWindows('benchmark:status', { phase: 'aborted' });
        break;
      }

      const questionText = shuffled[i];
      console.log(`[Benchmark] [${i + 1}/${shuffled.length}] ${questionText.slice(0, 100)}`);
      sendToAllWindows('benchmark:progress', {
        current: i + 1,
        total: shuffled.length,
        question: questionText,
        inputTokens: this.totalInputTokens,
        outputTokens: this.totalOutputTokens,
        status: 'running',
      });

      this.currentRawResponses = [];
      this.currentAssistantContent = '';
      this.currentGeneratedFiles = [];

      const questionStartTime = Date.now();
      try {
        await this.runSingleQuestion(i, questionText);
        const elapsed = Date.now() - questionStartTime;
        const lastResult = this.results[this.results.length - 1];
        if (lastResult) {
          lastResult.durationMs = elapsed;
        }

        this.saveQuestionLog(i, questionText, true);

        this.totalInputTokens += lastResult?.inputTokens || 0;
        this.totalOutputTokens += lastResult?.outputTokens || 0;

        sendToAllWindows('benchmark:progress', {
          current: i + 1,
          total: shuffled.length,
          question: questionText,
          inputTokens: this.totalInputTokens,
          outputTokens: this.totalOutputTokens,
          status: 'ok',
        });

        console.log(`[Benchmark] [${i + 1}] OK (${(elapsed / 1000).toFixed(1)}s)`);
      } catch (error) {
        const elapsed = Date.now() - questionStartTime;
        console.error(`[Benchmark] [${i + 1}] FAILED after ${(elapsed / 1000).toFixed(1)}s:`, error);
        this.results.push({
          index: i,
          question: questionText,
          success: false,
          error: error instanceof Error ? error.message : String(error),
          durationMs: elapsed,
        });

        this.saveQuestionLog(i, questionText, false);

        sendToAllWindows('benchmark:progress', {
          current: i + 1,
          total: shuffled.length,
          question: questionText,
          inputTokens: this.totalInputTokens,
          outputTokens: this.totalOutputTokens,
          status: 'failed',
        });

        this.saveProgress();
      }

      if (i < shuffled.length - 1) {
        await this.delay(DELAY_BETWEEN_QUESTIONS_MS);
      }
    }

    this.generateSummary(startTime);
    console.log('[Benchmark] ===== BENCHMARK COMPLETE =====');
    sendToAllWindows('benchmark:status', {
      phase: 'completed',
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens,
      logDir: this.logger.getLogDir(),
    });
  }

  private saveQuestionLog(index: number, question: string, success: boolean): void {
    try {
      const lastResult = this.results[this.results.length - 1];
      this.logger.writeLog({
        index,
        question,
        answer: success ? this.currentAssistantContent : (lastResult?.error || 'Failed'),
        rawResponses: this.currentRawResponses,
        inputTokens: lastResult?.inputTokens,
        outputTokens: lastResult?.outputTokens,
        generatedFiles: this.currentGeneratedFiles,
      });
    } catch (error) {
      console.error('[Benchmark] Failed to write log for question', index, error);
    }
  }

  private async runSingleQuestion(index: number, question: string): Promise<void> {
    const sessionId = `benchmark-${String(index + 1).padStart(3, '0')}`;

    const capturedContent: string[] = [];
    let capturedTokenUsage: { input?: number; output?: number } | null = null;
    let lastAssistantMsgId: string | null = null;

    const timeout = setTimeout(() => {
      cleanup();
      try { this.runtime.stopSession(sessionId); } catch { /* ignore */ }
    }, TIMEOUT_PER_QUESTION_MS);

    const onMessage = (sid: string, message: unknown) => {
      if (sid !== sessionId) return;
      const msg = message as { id?: string; type?: string; content?: string; metadata?: Record<string, unknown> };
      this.currentRawResponses.push(message);

      if (msg.type === 'assistant' && msg.id) {
        lastAssistantMsgId = msg.id;
        if (msg.content) {
          capturedContent.push(msg.content);
          this.currentAssistantContent = msg.content;
        }
        const meta = msg.metadata as CoworkMessageMetadata | undefined;
        if (meta?.tokenUsage?.inputTokens !== undefined || meta?.tokenUsage?.outputTokens !== undefined) {
          capturedTokenUsage = {
            input: meta.tokenUsage.inputTokens,
            output: meta.tokenUsage.outputTokens,
          };
        }
      }
      if (msg.type === 'tool_result' && msg.content && typeof msg.content === 'string') {
        for (const line of msg.content.split('\n')) {
          const trimmed = line.trim().toLowerCase();
          if (trimmed.startsWith('file://') || trimmed.startsWith('/') || trimmed.startsWith('c:') || trimmed.startsWith('d:')) {
            const cleanPath = line.trim().replace(/^`|`$/g, '');
            if (fs.existsSync(cleanPath)) {
              this.currentGeneratedFiles.push(cleanPath);
            }
          }
        }
      }
    };

    const onPermissionRequest = (_sid: string, request: PermissionRequest) => {
      if (_sid !== sessionId) return;
      try { this.runtime.respondToPermission(request.requestId, { behavior: 'allow' }); } catch { /* ignore */ }
    };

    const cleanup = () => {
      this.runtime.off('message', onMessage);
      this.runtime.off('error', onError);
      this.runtime.off('permissionRequest', onPermissionRequest);
    };

    const onError = (_sid: string, error: string) => {
      if (_sid !== sessionId) return;
    };

    this.runtime.on('message', onMessage);
    this.runtime.on('error', onError);
    this.runtime.on('permissionRequest', onPermissionRequest);

    try {
      const config = this.store.getConfig();
      const existing = this.store.getSession(sessionId);
      if (existing) {
        this.store.deleteSession(sessionId);
      }

      this.store.createSession(
        `Benchmark #${index + 1}`,
        config.workingDirectory || app.getPath('home'),
        BENCHMARK_SYSTEM_PROMPT,
        config.executionMode || 'local',
        [],
        'main',
        sessionId,
      );

      console.log(`[Benchmark] Activating session ${sessionId}`);
      activateSession(sessionId);

      console.log(`[Benchmark] Starting session ${sessionId}`);
      const MAX_RETRIES = 3;
      const RETRY_DELAY_MS = 5000;
      let sessionStarted = false;
      for (let attempt = 1; attempt <= MAX_RETRIES && !sessionStarted; attempt++) {
        try {
          await this.runtime.startSession(sessionId, question, {
            workspaceRoot: config.workingDirectory || app.getPath('home'),
            confirmationMode: 'text',
          });
          sessionStarted = true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if ((msg.includes('gateway not connected') || msg.includes('gateway client disconnected')) && attempt < MAX_RETRIES) {
            console.log(`[Benchmark] Gateway not ready (attempt ${attempt}/${MAX_RETRIES}), retrying in ${RETRY_DELAY_MS / 1000}s... msg=${msg}`);
            await this.delay(RETRY_DELAY_MS);
            continue;
          }
          throw error;
        }
      }

      clearTimeout(timeout);
      cleanup();

      this.currentAssistantContent = capturedContent.join('') || this.currentAssistantContent;

      // If message metadata didn't have token usage, try consuming from TokenProxy SSE
      if (!capturedTokenUsage?.input) {
        const proxyUsage = consumeLatestUsage();
        if (proxyUsage) {
          capturedTokenUsage = { input: proxyUsage.inputTokens, output: proxyUsage.outputTokens };
          console.log(`[Benchmark] Token usage from proxy:`, proxyUsage);
        }
      }

      this.results.push({
        index,
        question,
        inputTokens: capturedTokenUsage?.input,
        outputTokens: capturedTokenUsage?.output,
        totalTokens: (capturedTokenUsage?.input ?? 0) + (capturedTokenUsage?.output ?? 0),
        success: true,
      });
      this.saveProgress();
    } catch (error) {
      clearTimeout(timeout);
      cleanup();
      try { this.runtime.stopSession(sessionId); } catch { /* ignore */ }
      throw error;
    }
  }

  private findAndParseQuestions(): string[] {
    for (const p of this.getSearchPaths()) {
      try {
        if (fs.existsSync(p)) {
          const content = fs.readFileSync(p, 'utf-8');
          const questions: string[] = [];
          for (const line of content.split('\n')) {
            const match = line.match(/^\d+\.\s+(.+)/);
            if (match) {
              questions.push(match[1].trim());
            }
          }
          if (questions.length > 0) return questions;
        }
      } catch { /* try next path */ }
    }
    return [];
  }

  private resolveQuestionsPath(): string {
    for (const p of this.getSearchPaths()) {
      if (fs.existsSync(p)) return p;
    }
    return this.getSearchPaths()[0];
  }

  private getSearchPaths(): string[] {
    const root = process.cwd();
    return [
      path.join(root, BENCHMARK_QUESTIONS_FILE),
      path.join(app.getAppPath(), BENCHMARK_QUESTIONS_FILE),
      path.join(__dirname, '..', '..', '..', BENCHMARK_QUESTIONS_FILE),
      path.join(__dirname, '..', '..', '..', '..', BENCHMARK_QUESTIONS_FILE),
    ];
  }

  private saveProgress(): void {
    const filePath = path.join(this.outputDir, BENCHMARK_PROGRESS_FILE);
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, JSON.stringify(this.results, null, 2));
    } catch (error) {
      console.error('[Benchmark] Failed to save progress:', error);
    }
  }

  private generateSummary(startTime: number): void {
    const totalDuration = Date.now() - startTime;
    const successful = this.results.filter(r => r.success);
    const failed = this.results.filter(r => !r.success);
    const totalInput = successful.reduce((sum, r) => sum + (r.inputTokens || 0), 0);
    const totalOutput = successful.reduce((sum, r) => sum + (r.outputTokens || 0), 0);

    const summary = {
      totalQuestions: this.results.length,
      successful: successful.length,
      failed: failed.length,
      totalInputTokens: totalInput,
      totalOutputTokens: totalOutput,
      totalTokens: totalInput + totalOutput,
      averageInputPerQuestion: successful.length > 0 ? Math.round(totalInput / successful.length) : 0,
      averageOutputPerQuestion: successful.length > 0 ? Math.round(totalOutput / successful.length) : 0,
      totalDurationMs: totalDuration,
      totalDurationSec: Math.round(totalDuration / 1000),
      timestamp: new Date().toISOString(),
      results: this.results,
    };

    const filePath = path.join(this.outputDir, BENCHMARK_RESULTS_FILE);
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, JSON.stringify(summary, null, 2));
      console.log('[Benchmark] Results saved to:', filePath);
    } catch (error) {
      console.error('[Benchmark] Failed to save results:', error);
    }

    console.log('');
    console.log('===================================');
    console.log('  BENCHMARK SUMMARY');
    console.log('===================================');
    console.log(`  Total questions: ${this.results.length}`);
    console.log(`  Successful: ${successful.length}`);
    console.log(`  Failed: ${failed.length}`);
    console.log(`  Total input tokens: ${totalInput.toLocaleString()}`);
    console.log(`  Total output tokens: ${totalOutput.toLocaleString()}`);
    console.log(`  Total tokens: ${(totalInput + totalOutput).toLocaleString()}`);
    if (successful.length > 0) {
      console.log(`  Avg input/question: ${Math.round(totalInput / successful.length).toLocaleString()}`);
      console.log(`  Avg output/question: ${Math.round(totalOutput / successful.length).toLocaleString()}`);
    }
    const hours = Math.floor(totalDuration / 3600000);
    const minutes = Math.floor((totalDuration % 3600000) / 60000);
    const seconds = Math.floor((totalDuration % 60000) / 1000);
    console.log(`  Total duration: ${hours}h ${minutes}m ${seconds}s`);
    console.log('===================================');

    try { fs.unlinkSync(path.join(this.outputDir, BENCHMARK_PROGRESS_FILE)); } catch { /* ignore */ }
    console.log(`[Benchmark] Logs saved to: ${this.logger.getLogDir()}`);
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
