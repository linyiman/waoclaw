import React, { useState, useEffect, useCallback, useRef } from 'react';
import { XMarkIcon, MinusIcon, FolderOpenIcon, PlayIcon } from '@heroicons/react/24/outline';

interface BenchmarkProgressData {
  current: number;
  total: number;
  question: string;
  inputTokens: number;
  outputTokens: number;
  status: 'running' | 'ok' | 'failed';
}

interface BenchmarkStatusData {
  phase: 'started' | 'completed' | 'error' | 'aborted';
  totalInputTokens?: number;
  totalOutputTokens?: number;
  message?: string;
  logDir?: string;
}

const BenchmarkOverlay: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [data, setData] = useState<BenchmarkProgressData | null>(null);
  const [finalStatus, setFinalStatus] = useState<string | null>(null);
  const [logDir, setLogDir] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [starting, setStarting] = useState(false);

  // Expose state via custom event so App.tsx can show overlay on start
  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;

  useEffect(() => {
    const unsubProgress = window.electron.ipcRenderer.on(
      'benchmark:progress',
      (event: BenchmarkProgressData) => {
        setData({
          current: event.current,
          total: event.total,
          question: event.question,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          status: event.status,
        });
        setVisible(true);
        setFinalStatus(null);
        setIsRunning(true);
      }
    );

    const unsubStatus = window.electron.ipcRenderer.on(
      'benchmark:status',
      (event: BenchmarkStatusData) => {
        if (event.logDir) setLogDir(event.logDir);
        if (event.phase === 'completed') {
          setFinalStatus('全部完成');
          setIsRunning(false);
        } else if (event.phase === 'error') {
          setFinalStatus(`错误: ${event.message ?? '未知错误'}`);
          setIsRunning(false);
        } else if (event.phase === 'aborted') {
          setFinalStatus('已中止');
          setIsRunning(false);
        } else if (event.phase === 'started') {
          setData(null);
          setFinalStatus(null);
          setVisible(true);
          setIsRunning(true);
        }
      }
    );

    // Listen for manual show events (e.g. from App when user wants to start)
    const unsubShow = window.electron.ipcRenderer.on(
      'benchmark:show',
      () => {
        setVisible(true);
        setFinalStatus('点击下方按钮开始执行题库');
      }
    );

    return () => {
      unsubProgress();
      unsubStatus();
      unsubShow();
    };
  }, []);

  const handleClose = useCallback(() => {
    setVisible(false);
  }, []);

  const handleMinimize = useCallback(() => {
    setMinimized((v) => !v);
  }, []);

  const handleOpenLogDir = useCallback(() => {
    if (logDir) {
      window.electron.shell.showItemInFolder(logDir);
    }
  }, [logDir]);

  const handleStartBenchmark = useCallback(async () => {
    if (starting || isRunning) return;
    setStarting(true);
    setFinalStatus(null);
    setData(null);
    try {
      const result = await window.electron.benchmark.start();
      if (!result.success) {
        setFinalStatus(`启动失败: ${result.error ?? '未知错误'}`);
      }
    } catch (err: any) {
      setFinalStatus(`启动失败: ${err?.message ?? String(err)}`);
    } finally {
      setStarting(false);
    }
  }, [starting, isRunning]);

  if (!visible) return null;

  const inputTokens = data?.inputTokens ?? 0;
  const outputTokens = data?.outputTokens ?? 0;
  const totalTokens = inputTokens + outputTokens;

  const statusColor =
    data?.status === 'running'
      ? 'text-blue-400'
      : data?.status === 'failed'
      ? 'text-red-400'
      : data?.status === 'ok'
      ? 'text-green-400'
      : 'text-gray-400';

  const statusLabel =
    data?.status === 'running'
      ? '执行中'
      : data?.status === 'failed'
      ? '失败'
      : data?.status === 'ok'
      ? '完成'
      : '';

  return (
    <div className="fixed bottom-4 right-4 z-[9999] select-none" style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <div
        className="rounded-xl border border-border/60 bg-surface/95 backdrop-blur shadow-2xl overflow-hidden"
        style={{ minWidth: minimized ? 'auto' : 420, maxWidth: 520 }}
      >
        {/* Header */}
        <div className="flex items-center justify-between bg-primary/10 px-4 py-2.5">
          <div className="flex items-center gap-2">
            {(data?.status === 'running' || isRunning) && (
              <span className="h-2.5 w-2.5 rounded-full bg-blue-400 animate-pulse" />
            )}
            {finalStatus && !isRunning && (
              <span className="h-2.5 w-2.5 rounded-full bg-green-400" />
            )}
            <span className="text-sm font-semibold text-foreground tracking-wide">
              时硕题库 Benchmark
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={handleMinimize}
              className="p-1 rounded-md hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
              title={minimized ? '展开' : '收起'}
            >
              <MinusIcon className="h-4 w-4 text-secondary" />
            </button>
            <button
              onClick={handleClose}
              className="p-1 rounded-md hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors"
              title="关闭"
            >
              <XMarkIcon className="h-4 w-4 text-secondary" />
            </button>
          </div>
        </div>

        {minimized ? null : (
          <div className="px-4 py-3 space-y-3">
            {/* Start button - shown when no benchmark is running */}
            {!isRunning && !data && (
              <div className="flex flex-col items-center gap-3 py-4">
                <p className="text-sm text-secondary text-center">
                  {finalStatus || '点击下方按钮开始执行题库'}
                </p>
                <button
                  onClick={handleStartBenchmark}
                  disabled={starting}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-primary text-white font-semibold text-sm hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                >
                  {starting ? (
                    <>
                      <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                      启动中...
                    </>
                  ) : (
                    <>
                      <PlayIcon className="h-4 w-4" />
                      开始执行 Benchmark
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Progress */}
            {data && (
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-secondary uppercase tracking-wide">进度</span>
                <span className="text-lg font-bold text-foreground">
                  {data.current} / {data.total}
                </span>
              </div>
            )}

            {/* Progress bar */}
            {data && (
              <div className="w-full h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    data.status === 'running'
                      ? 'bg-blue-500'
                      : data.status === 'failed'
                      ? 'bg-red-500'
                      : 'bg-green-500'
                  }`}
                  style={{ width: `${(data.current / data.total) * 100}%` }}
                />
              </div>
            )}

            {/* Current question */}
            {data && (
              <div>
                <span className="text-xs font-medium text-secondary uppercase tracking-wide">当前题目</span>
                <p className="text-sm text-foreground mt-0.5 leading-snug line-clamp-2">
                  {data.question}
                </p>
                <span className={`text-xs font-medium mt-0.5 inline-block ${statusColor}`}>
                  {statusLabel}
                </span>
              </div>
            )}

            {/* Tokens */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-blue-50 dark:bg-blue-500/10 p-2.5 text-center">
                <span className="text-xxs text-secondary uppercase block">输入</span>
                <span className="text-xl font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                  {inputTokens.toLocaleString()}
                </span>
              </div>
              <div className="rounded-lg bg-purple-50 dark:bg-purple-500/10 p-2.5 text-center">
                <span className="text-xxs text-secondary uppercase block">输出</span>
                <span className="text-xl font-bold text-purple-600 dark:text-purple-400 tabular-nums">
                  {outputTokens.toLocaleString()}
                </span>
              </div>
              <div className="rounded-lg bg-amber-50 dark:bg-amber-500/10 p-2.5 text-center">
                <span className="text-xxs text-secondary uppercase block">总计</span>
                <span className="text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {totalTokens.toLocaleString()}
                </span>
              </div>
            </div>

            {/* Open logs button */}
            {logDir && (
              <div className="flex justify-center">
                <button
                  onClick={handleOpenLogDir}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-xs font-medium text-secondary transition-colors"
                >
                  <FolderOpenIcon className="h-3.5 w-3.5" />
                  打开日志目录
                </button>
              </div>
            )}

            {/* Final status */}
            {finalStatus && !data && (
              <div className="text-center py-1">
                <span className="text-base font-semibold text-green-600 dark:text-green-400">
                  ✅ {finalStatus}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Minimized view */}
        {minimized && data && (
          <div className="px-4 py-2 flex items-center gap-3">
            <span className={`text-xs font-medium ${statusColor}`}>
              {data.current}/{data.total}
            </span>
            {data.status === 'running' && (
              <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse" />
            )}
            <span className="text-lg font-bold tabular-nums text-foreground">
              {totalTokens.toLocaleString()}
            </span>
            <span className="text-xxs text-secondary">tokens</span>
          </div>
        )}
      </div>
    </div>
  );
};

export default BenchmarkOverlay;
