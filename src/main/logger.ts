/**
 * logger.ts - 日志模块
 * 
 * 本模块基于 electron-log 提供统一的日志管理功能，包括：
 * - 拦截 console.* 方法，自动将输出写入文件和控制台
 * - 每日轮转的日志文件命名策略
 * - 自动清理超过保留期的旧日志文件
 * 
 * 日志文件位置：
 *   macOS:   ~/Library/Logs/WaoClawAI/main-YYYY-MM-DD.log
 *   Windows: %USERPROFILE%\AppData\Roaming\WaoClawAI\logs\main-YYYY-MM-DD.log
 *   Linux:   ~/.config/WaoClawAI/logs/main-YYYY-MM-DD.log
 * 
 * 轮转策略：
 *   - 每日一个日志文件（按日历日期命名）
 *   - 单个文件最大 80 MB；超出时 electron-log 自动轮转到 .old.log
 *   - 启动时清理超过 7 天的旧日志文件
 */

import path from 'path';
import fs from 'fs';
import log from 'electron-log/main';

/** 日志保留天数 */
const LOG_RETENTION_DAYS = 7;
/** 单个日志文件最大大小（80 MB） */
const LOG_MAX_SIZE = 80 * 1024 * 1024;

/** 首次 resolvePathFn 调用时捕获的日志目录路径，用于清理和导出 */
let _logDir: string | undefined;

/**
 * 获取今天的日期字符串（YYYY-MM-DD 格式）
 * @returns 日期字符串
 */
function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 获取日志目录路径
 * @returns 日志目录路径
 */
function logDir(): string {
  return _logDir ?? path.dirname(log.transports.file.getFile().path);
}

/**
 * 初始化日志系统
 * 必须在主进程早期调用，在任何 console 输出之前
 */
export function initLogger(): void {
  // 每日轮转：每个日历日一个文件
  log.transports.file.resolvePathFn = (vars) => {
    _logDir = vars.libraryDefaultDir;
    return path.join(vars.libraryDefaultDir, `main-${todayStr()}.log`);
  };

  // 文件传输配置
  log.transports.file.level = 'debug';
  log.transports.file.maxSize = LOG_MAX_SIZE;
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}';

  // 控制台传输配置
  log.transports.console.level = 'debug';
  log.transports.console.format = '{text}';

  // 拦截 console.* 方法，使所有现有文件中的 console.log/error/warn
  // 自动被捕获，无需修改任何代码
  // electron-log 能正确序列化 Error 对象（包含堆栈跟踪），
  // 不像 JSON.stringify 会将 Error 实例输出为 '{}'
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const originalDebug = console.debug;

  console.log = (...args: any[]) => {
    originalLog.apply(console, args);
    log.info(...args);
  };
  console.error = (...args: any[]) => {
    originalError.apply(console, args);
    log.error(...args);
  };
  console.warn = (...args: any[]) => {
    originalWarn.apply(console, args);
    log.warn(...args);
  };
  console.info = (...args: any[]) => {
    originalInfo.apply(console, args);
    log.info(...args);
  };
  console.debug = (...args: any[]) => {
    originalDebug.apply(console, args);
    log.debug(...args);
  };

  // 禁用 electron-log 自带的控制台传输，避免双重打印
  // （我们已经在上面调用了 originalLog，所以 electron-log 只需写入文件）
  log.transports.console.level = false;

  // 删除超过保留期的旧日志文件
  pruneOldLogs();

  // 记录启动标记
  log.info('='.repeat(60));
  log.info(`WaoClawAI started (${process.platform} ${process.arch})`);
  log.info('='.repeat(60));
}

/**
 * 删除超过保留期的每日 main-*.log 文件
 * 根据文件的修改时间（mtime）判断是否超过保留窗口
 */
function pruneOldLogs(): void {
  const dir = logDir();
  if (!fs.existsSync(dir)) return;

  const cutoffMs = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  for (const file of fs.readdirSync(dir)) {
    // 只处理匹配日志文件名模式的文件
    if (!/^main-\d{4}-\d{2}-\d{2}(\.old)?\.log$/.test(file)) continue;
    const filePath = path.join(dir, file);
    try {
      if (fs.statSync(filePath).mtimeMs < cutoffMs) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // 忽略单个文件删除失败
    }
  }
}

/**
 * 获取今天的日志文件路径（用于显示或在文件夹中打开）
 * @returns 日志文件完整路径
 */
export function getLogFilePath(): string {
  return log.transports.file.getFile().path;
}

/**
 * 返回最近 7 天内所有每日主日志文件的归档条目
 * 适合直接传递给 exportLogsZip
 * 
 * @returns 归档条目数组，包含归档名称和文件路径
 */
export function getRecentMainLogEntries(): Array<{ archiveName: string; filePath: string }> {
  const dir = logDir();
  if (!fs.existsSync(dir)) return [];

  const cutoffMs = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  return fs.readdirSync(dir)
    .filter((f) => /^main-\d{4}-\d{2}-\d{2}(\.old)?\.log$/.test(f))
    .map((f) => ({ archiveName: f, filePath: path.join(dir, f) }))
    .filter(({ filePath }) => {
      try {
        return fs.statSync(filePath).mtimeMs >= cutoffMs;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.archiveName.localeCompare(b.archiveName));
}

/**
 * 日志实例，供需要直接使用日志的地方使用
 */
export { log };
