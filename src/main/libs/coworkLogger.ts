/**
 * coworkLogger.ts - Cowork 日志记录模块
 * 
 * 本模块提供 Cowork 功能的日志记录功能，包括：
 * - 带时间戳的结构化日志（INFO、WARN、ERROR）
 * - 日志文件轮转（5MB 限制）
 * - 时区感知的 ISO 8601 格式时间戳
 * - 额外字段序列化支持
 * 
 * 日志格式：
 * [2024-01-01T12:00:00.000+08:00] [INFO] [TAG] message
 *   key1: value1
 *   key2: value2
 * 
 * 日志路径：userData/logs/cowork.log
 */

import { app } from 'electron';
import fs from 'fs';
import path from 'path';

/** 最大日志文件大小（5MB） */
const MAX_LOG_SIZE = 5 * 1024 * 1024;

/** 日志文件路径缓存 */
let logFilePath: string | null = null;

/**
 * 获取日志文件路径
 * @returns 日志文件的绝对路径
 */
function getLogFilePath(): string {
  if (!logFilePath) {
    const logDir = path.join(app.getPath('userData'), 'logs');
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    logFilePath = path.join(logDir, 'cowork.log');
  }
  return logFilePath;
}

/**
 * 检查日志文件大小，超过限制时轮转
 * 轮转策略：将当前日志重命名为 .old，创建新日志文件
 */
function rotateIfNeeded(): void {
  try {
    const filePath = getLogFilePath();
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_LOG_SIZE) {
      const backupPath = filePath + '.old';
      if (fs.existsSync(backupPath)) {
        fs.unlinkSync(backupPath);
      }
      fs.renameSync(filePath, backupPath);
    }
  } catch {
    // ignore rotation errors
  }
}

/**
 * 格式化当前时间为 ISO 8601 格式（带时区偏移）
 * @returns 格式化后的时间戳字符串
 */
function formatTimestamp(): string {
  const date = new Date();
  const pad = (value: number, length = 2): string => value.toString().padStart(length, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hour = pad(date.getHours());
  const minute = pad(date.getMinutes());
  const second = pad(date.getSeconds());
  const millisecond = pad(date.getMilliseconds(), 3);

  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMinutes);
  const offsetHour = pad(Math.floor(absOffset / 60));
  const offsetMinute = pad(absOffset % 60);

  return `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}${sign}${offsetHour}:${offsetMinute}`;
}

/**
 * 写入 Cowork 日志
 * @param level - 日志级别（INFO、WARN、ERROR）
 * @param tag - 日志标签（用于区分不同模块）
 * @param message - 日志消息
 * @param extra - 额外的键值对（会被序列化为 JSON）
 */
export function coworkLog(level: 'INFO' | 'WARN' | 'ERROR', tag: string, message: string, extra?: Record<string, unknown>): void {
  try {
    rotateIfNeeded();
    const parts = [`[${formatTimestamp()}] [${level}] [${tag}] ${message}`];
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        const serialized = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        parts.push(`  ${key}: ${serialized}`);
      }
    }
    parts.push('');
    fs.appendFileSync(getLogFilePath(), parts.join('\n'), 'utf-8');
  } catch {
    // Logging should never throw
  }
}

/**
 * 获取 Cowork 日志文件路径
 * @returns 日志文件的绝对路径
 */
export function getCoworkLogPath(): string {
  return getLogFilePath();
}
