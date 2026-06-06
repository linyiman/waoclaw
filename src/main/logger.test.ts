/**
 * logger.test.ts - 日志模块单元测试
 * 
 * 本文件测试 logger.ts 中的核心逻辑：
 *   - 日志文件名模式（每日轮转命名）
 *   - pruneOldLogs：哪些文件会被删除
 *   - getRecentMainLogEntries：哪些文件会被包含及其排序
 * 
 * 测试策略：
 * - 由于 electron-log 无法在 Electron 主进程外加载，
 *   因此本测试文件镜像了 logger.ts 中的核心逻辑
 * - 任何对 logger.ts 常量或正则表达式的修改都必须同步反映在此文件中
 */

import { test, expect } from 'vitest';

// ---------------------------------------------------------------------------
// 从 logger.ts 镜像的逻辑和常量
// ---------------------------------------------------------------------------

/** 日志保留天数 */
const LOG_RETENTION_DAYS = 7;
/** 日志文件匹配正则：匹配 main-YYYY-MM-DD.log 和 main-YYYY-MM-DD.old.log */
const LOG_FILE_RE = /^main-\d{4}-\d{2}-\d{2}(\.old)?\.log$/;

/** 文件条目类型 */
type FileEntry = { name: string; mtimeMs: number };

/**
 * 判断文件是否足够旧可以被清理
 * @param mtimeMs - 文件修改时间（毫秒）
 * @param nowMs - 当前时间（毫秒）
 * @returns 是否可清理
 */
function isPrunable(mtimeMs: number, nowMs: number): boolean {
  return mtimeMs < nowMs - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * 判断文件是否在保留窗口内
 * @param mtimeMs - 文件修改时间（毫秒）
 * @param nowMs - 当前时间（毫秒）
 * @returns 是否在保留窗口内
 */
function isRecent(mtimeMs: number, nowMs: number): boolean {
  return mtimeMs >= nowMs - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * 模拟 getRecentMainLogEntries：在虚拟目录上过滤和排序
 * @param files - 文件列表
 * @param nowMs - 当前时间
 * @returns 符合条件的日志文件条目
 */
function recentEntries(files: FileEntry[], nowMs: number): Array<{ archiveName: string }> {
  return files
    .filter((f) => LOG_FILE_RE.test(f.name))
    .filter((f) => isRecent(f.mtimeMs, nowMs))
    .map((f) => ({ archiveName: f.name }))
    .sort((a, b) => a.archiveName.localeCompare(b.archiveName));
}

/**
 * 模拟 pruneOldLogs：返回将被删除的文件名列表
 * @param files - 文件列表
 * @param nowMs - 当前时间
 * @returns 将被删除的文件名
 */
function filesToPrune(files: FileEntry[], nowMs: number): string[] {
  return files
    .filter((f) => LOG_FILE_RE.test(f.name))
    .filter((f) => isPrunable(f.mtimeMs, nowMs))
    .map((f) => f.name);
}

// ---------------------------------------------------------------------------
// 测试辅助函数
// ---------------------------------------------------------------------------

/** 基准时间：2026-03-20T12:00:00Z */
const NOW = new Date('2026-03-20T12:00:00Z').getTime();
/** 一天的毫秒数 */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 计算 n 天前的时间戳
 * @param n - 天数
 * @returns 时间戳（毫秒）
 */
function daysAgo(n: number): number {
  return NOW - n * DAY_MS;
}

// ---------------------------------------------------------------------------
// 文件名模式测试
// ---------------------------------------------------------------------------

test('pattern: matches normal daily log', () => {
  expect(LOG_FILE_RE.test('main-2026-03-20.log')).toBeTruthy();
});

test('pattern: matches .old variant', () => {
  expect(LOG_FILE_RE.test('main-2026-03-19.old.log')).toBeTruthy();
});

test('pattern: matches oldest edge-case date', () => {
  expect(LOG_FILE_RE.test('main-2026-03-13.log')).toBeTruthy();
});

test('pattern: rejects plain main.log', () => {
  expect(LOG_FILE_RE.test('main.log')).toBeFalsy();
});

test('pattern: rejects cowork log', () => {
  expect(LOG_FILE_RE.test('cowork.log')).toBeFalsy();
});

test('pattern: rejects partial date', () => {
  expect(LOG_FILE_RE.test('main-2026-03.log')).toBeFalsy();
});

test('pattern: rejects non-log extension', () => {
  expect(LOG_FILE_RE.test('main-2026-03-20.txt')).toBeFalsy();
});

test('pattern: rejects extra prefix', () => {
  expect(LOG_FILE_RE.test('renderer-2026-03-20.log')).toBeFalsy();
});

// ---------------------------------------------------------------------------
// pruneOldLogs 边界行为测试
// ---------------------------------------------------------------------------

test('prune: file exactly at retention boundary is kept', () => {
  const cutoffMs = NOW - LOG_RETENTION_DAYS * DAY_MS;
  const files = [{ name: 'main-2026-03-13.log', mtimeMs: cutoffMs }];
  expect(filesToPrune(files, NOW)).toEqual([]);
});

test('prune: file 1 ms before boundary is deleted', () => {
  const cutoffMs = NOW - LOG_RETENTION_DAYS * DAY_MS;
  const files = [{ name: 'main-2026-03-13.log', mtimeMs: cutoffMs - 1 }];
  expect(filesToPrune(files, NOW)).toEqual(['main-2026-03-13.log']);
});

test("prune: today's file is not deleted", () => {
  const files = [{ name: 'main-2026-03-20.log', mtimeMs: daysAgo(0) }];
  expect(filesToPrune(files, NOW)).toEqual([]);
});

test('prune: file from 6 days ago is kept', () => {
  const files = [{ name: 'main-2026-03-14.log', mtimeMs: daysAgo(6) }];
  expect(filesToPrune(files, NOW)).toEqual([]);
});

test('prune: file from 8 days ago is deleted', () => {
  const files = [{ name: 'main-2026-03-12.log', mtimeMs: daysAgo(8) }];
  expect(filesToPrune(files, NOW)).toEqual(['main-2026-03-12.log']);
});

test('prune: .old variant from 8 days ago is deleted', () => {
  const files = [{ name: 'main-2026-03-12.old.log', mtimeMs: daysAgo(8) }];
  expect(filesToPrune(files, NOW)).toEqual(['main-2026-03-12.old.log']);
});

test('prune: non-matching files are never pruned', () => {
  const files = [
    { name: 'cowork.log',   mtimeMs: daysAgo(30) },
    { name: 'renderer.log', mtimeMs: daysAgo(30) },
    { name: 'main.log',     mtimeMs: daysAgo(30) },
  ];
  expect(filesToPrune(files, NOW)).toEqual([]);
});

test('prune: mixed — only old main-date files are deleted', () => {
  const files = [
    { name: 'main-2026-03-20.log', mtimeMs: daysAgo(0) },  // 保留
    { name: 'main-2026-03-15.log', mtimeMs: daysAgo(5) },  // 保留
    { name: 'main-2026-03-12.log', mtimeMs: daysAgo(8) },  // 删除
    { name: 'cowork.log',          mtimeMs: daysAgo(30) }, // 忽略
  ];
  expect(filesToPrune(files, NOW)).toEqual(['main-2026-03-12.log']);
});

// ---------------------------------------------------------------------------
// getRecentMainLogEntries 过滤和排序测试
// ---------------------------------------------------------------------------

test('entries: empty dir returns empty array', () => {
  expect(recentEntries([], NOW)).toEqual([]);
});

test('entries: only non-matching files returns empty array', () => {
  const files = [
    { name: 'cowork.log', mtimeMs: daysAgo(1) },
    { name: 'main.log',   mtimeMs: daysAgo(1) },
  ];
  expect(recentEntries(files, NOW)).toEqual([]);
});

test("entries: today's file is included", () => {
  const files = [{ name: 'main-2026-03-20.log', mtimeMs: daysAgo(0) }];
  const result = recentEntries(files, NOW);
  expect(result.length).toBe(1);
  expect(result[0].archiveName).toBe('main-2026-03-20.log');
});

test('entries: file from exactly 7 days ago (at cutoff) is included', () => {
  const cutoffMs = NOW - LOG_RETENTION_DAYS * DAY_MS;
  const files = [{ name: 'main-2026-03-13.log', mtimeMs: cutoffMs }];
  expect(recentEntries(files, NOW).length).toBe(1);
});

test('entries: file older than 7 days is excluded', () => {
  const files = [{ name: 'main-2026-03-12.log', mtimeMs: daysAgo(8) }];
  expect(recentEntries(files, NOW).length).toBe(0);
});

test('entries: .old variant within retention is included', () => {
  const files = [{ name: 'main-2026-03-19.old.log', mtimeMs: daysAgo(1) }];
  const result = recentEntries(files, NOW);
  expect(result.length).toBe(1);
  expect(result[0].archiveName).toBe('main-2026-03-19.old.log');
});

test('entries: results are sorted alphabetically', () => {
  const files = [
    { name: 'main-2026-03-20.log', mtimeMs: daysAgo(0) },
    { name: 'main-2026-03-17.log', mtimeMs: daysAgo(3) },
    { name: 'main-2026-03-19.log', mtimeMs: daysAgo(1) },
    { name: 'main-2026-03-18.log', mtimeMs: daysAgo(2) },
  ];
  const names = recentEntries(files, NOW).map((e) => e.archiveName);
  expect(names).toEqual([
    'main-2026-03-17.log',
    'main-2026-03-18.log',
    'main-2026-03-19.log',
    'main-2026-03-20.log',
  ]);
});

test('entries: full 7-day window all included, day 8 excluded', () => {
  const files = Array.from({ length: 9 }, (_, i) => ({
    name: `main-2026-03-${String(20 - i).padStart(2, '0')}.log`,
    mtimeMs: daysAgo(i),
  }));
  const result = recentEntries(files, NOW);
  expect(result.length >= 7).toBeTruthy();
  expect(result.some((e) => e.archiveName === 'main-2026-03-12.log')).toBeFalsy();
});
