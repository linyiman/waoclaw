/**
 * fsCompat - 文件系统兼容性模块
 * 
 * 本模块提供安全的递归复制功能，替代 fs.cpSync。
 * 
 * 问题背景：
 * - 在某些 Node.js/Electron 版本中，当源路径包含非 ASCII 字符（如中文）时，
 *   fs.cpSync 在 Windows 上可能会崩溃（native-level 错误）
 * 
 * 解决方案：
 * - 使用 fs.readdirSync + fs.copyFileSync 作为构建块
 * - 这些函数通过 libuv 的宽字符 API 包装器，已验证能正确处理非 ASCII 路径
 * 
 * 功能特性：
 * - 支持递归复制目录
 * - 支持符号链接处理
 * - 支持强制覆盖和存在性检查
 * - 跨平台兼容（Windows/macOS/Linux）
 */

import fs from 'fs';
import path from 'path';

/**
 * 安全的递归复制函数
 * 
 * @param src - 源路径
 * @param dest - 目标路径
 * @param opts - 配置选项
 *   - dereference: 是否解引用符号链接（默认 false）
 *   - force: 是否强制覆盖已存在的文件（默认 false）
 *   - errorOnExist: 目标存在时是否报错（当前未使用）
 */
export function cpRecursiveSync(
  src: string,
  dest: string,
  opts: { dereference?: boolean; force?: boolean; errorOnExist?: boolean } = {}
): void {
  const { dereference = false, force = false } = opts;
  const stat = dereference ? fs.statSync(src) : fs.lstatSync(src);

  if (stat.isDirectory()) {
    // 处理目录：递归复制
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    for (const entry of fs.readdirSync(src)) {
      cpRecursiveSync(path.join(src, entry), path.join(dest, entry), opts);
    }
  } else if (stat.isFile()) {
    // 处理文件：复制文件内容
    if (fs.existsSync(dest) && !force) {
      return;
    }
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    fs.copyFileSync(src, dest);
  } else if (stat.isSymbolicLink()) {
    // 处理符号链接：重新创建链接
    if (fs.existsSync(dest)) {
      if (!force) return;
      fs.unlinkSync(dest);
    }
    const target = fs.readlinkSync(src);
    fs.symlinkSync(target, dest);
  }
}
