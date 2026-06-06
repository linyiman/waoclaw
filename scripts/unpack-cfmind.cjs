#!/usr/bin/env node

/**
 * Windows 安装后资源 tar 解压脚本
 *
 * 由 NSIS installer.nsh 的 customInstall 宏调用。
 * 通过 WaoClawAI.exe (ELECTRON_RUN_AS_NODE=1 模式) 执行。
 *
 * 用法: WaoClawAI.exe <本脚本路径> <tarPath> <destDir>
 *
 * 效果:
 *   输入: $INSTDIR/resources/win-resources.tar
 *   输出: $INSTDIR/resources/cfmind/, SKILLs/, python-win/
 *   tar 文件由 NSIS 脚本在解压后删除
 *
 * 依赖: 从 app.asar 内加载 tar npm 包 (Electron 内置 ASAR 透明读取支持)
 */

const fs = require('fs');
const path = require('path');

// ============================================================
// 参数解析
// ============================================================

const rawArgs = process.argv.slice(2);
const progressEnabled = rawArgs.includes('--progress');
const positionalArgs = rawArgs.filter((arg) => arg !== '--progress');
const tarPath = positionalArgs[0];
const destDir = positionalArgs[1];

if (!tarPath || !destDir) {
  console.error('[unpack-cfmind] Usage: WaoClawAI.exe unpack-cfmind.cjs <tarPath> <destDir>');
  process.exit(1);
}

if (!fs.existsSync(tarPath)) {
  console.error(`[unpack-cfmind] tar file not found: ${tarPath}`);
  process.exit(1);
}

// ============================================================
// 加载 tar 模块
// ============================================================

function loadTarModule() {
  // Strategy 1: Load from app.asar (Electron built-in ASAR read support)
  const resourcesDir = path.dirname(tarPath);
  const appAsar = path.join(resourcesDir, 'app.asar');
  const asarTarPath = path.join(appAsar, 'node_modules', 'tar');
  try {
    return require(asarTarPath);
  } catch (e) {
    console.error(`[unpack-cfmind] Failed to load tar from asar: ${e.message}`);
  }

  // Strategy 2: Direct require (may be in NODE_PATH)
  try {
    return require('tar');
  } catch {
    // Also failed
  }

  console.error('[unpack-cfmind] Error: cannot load tar module');
  console.error(`[unpack-cfmind] Tried: ${asarTarPath}`);
  process.exit(1);
}

// ============================================================
// 执行解压
// ============================================================

function reportProgress(percent, text, currentFile) {
  if (!progressEnabled) return;
  const payload = JSON.stringify({ percent, text, currentFile });
  process.stdout.write(`__UNPACK_PROGRESS__${payload}\n`);
}

async function main() {
  console.log(`[unpack-cfmind] Extracting: ${tarPath}`);
  console.log(`[unpack-cfmind] Destination: ${destDir}`);

  const tar = loadTarModule();
  const t0 = Date.now();

  // Ensure destination directory exists
  fs.mkdirSync(destDir, { recursive: true });

  reportProgress(0, '准备中...');

  let totalEntries = 0;
  await tar.t({
    file: tarPath,
    onentry: () => {
      totalEntries += 1;
    },
  });

  if (totalEntries === 0) {
    throw new Error('Archive is empty');
  }

  reportProgress(0, '正在扫描压缩包...');

  let extractedEntries = 0;
  let lastPercent = -1;

  // Extract tar using npm tar package (handles long paths, symlinks, etc.)
  await tar.extract({
    file: tarPath,
    cwd: destDir,
    onentry: (entry) => {
      extractedEntries += 1;
      const percent = Math.max(0, Math.min(100, Math.floor((extractedEntries / totalEntries) * 100)));
      if (percent !== lastPercent) {
        lastPercent = percent;
        reportProgress(
          percent,
          `解压中... ${percent}%`,
          typeof entry?.path === 'string' ? entry.path : '',
        );
      }
    },
  });

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[unpack-cfmind] Done in ${elapsed}s`);

  // Verify key directories exist
  const expectedDirs = ['cfmind'];
  for (const dir of expectedDirs) {
    const dirPath = path.join(destDir, dir);
    if (fs.existsSync(dirPath)) {
      console.log(`[unpack-cfmind] Verified: ${dir}/`);
    } else {
      console.error(`[unpack-cfmind] Warning: expected directory missing: ${dir}/`);
    }
  }

  reportProgress(100, '完成！');
  console.log('[unpack-cfmind] OK');
  process.exit(0);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[unpack-cfmind] Extraction failed: ${message}`);
  process.exit(1);
});
