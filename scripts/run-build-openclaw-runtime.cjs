'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function commandExists(command) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [command], { stdio: 'ignore' });
  return result.status === 0;
}

function resolveBashExecutable(rootDir) {
  if (process.platform !== 'win32') {
    return commandExists('bash') ? 'bash' : null;
  }

  // On Windows, we must use Git Bash (MSYS2), NOT WSL's bash.
  // WSL bash (WindowsApps\bash.exe) runs in a separate Linux environment and
  // cannot access Windows-installed node, npm, pnpm, etc.

  const isWslShim = (p) => {
    const lower = p.toLowerCase();
    return lower.includes('windowsapps\\bash.exe')
      || lower.endsWith('\\windows\\system32\\bash.exe')
      || lower.endsWith('\\windows\\system32\\wsl.exe');
  };

  // 1. Check all bash locations, prefer Git Bash over WSL bash.
  try {
    const result = spawnSync('where', ['bash'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status === 0 && result.stdout) {
      const paths = result.stdout.trim().split(/\r?\n/).map(p => p.trim()).filter(Boolean);
      const gitBash = paths.find(p => !isWslShim(p));
      if (gitBash) return gitBash;
    }
  } catch {}

  // 2. Derive bash path from git installation.
  try {
    const gitResult = spawnSync('where', ['git'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (gitResult.status === 0 && gitResult.stdout) {
      const gitPath = gitResult.stdout.trim().split(/\r?\n/)[0].trim();
      const gitRoot = path.resolve(path.dirname(gitPath), '..');
      const gitBashCandidates = [
        path.join(gitRoot, 'bin', 'bash.exe'),
        path.join(gitRoot, 'usr', 'bin', 'bash.exe'),
      ];
      for (const candidate of gitBashCandidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {}

  // 3. Bundled mingit bash.
  const candidates = [
    path.join(rootDir, 'resources', 'mingit', 'bin', 'bash.exe'),
    path.join(rootDir, 'resources', 'mingit', 'usr', 'bin', 'bash.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

const targetId = (process.argv[2] || '').trim();
if (!targetId) {
  console.error('[run-build-openclaw-runtime] Missing target id (example: mac-arm64, win-x64, linux-x64).');
  process.exit(1);
}

const rootDir = path.resolve(__dirname, '..');

// On Windows, use WSL for building to avoid Git Bash issues with npm install
if (process.platform === 'win32') {
  const { spawnSync } = require('child_process');
  
  // Convert Windows path to WSL path (e.g., D:\wao2\wao_claw_20260413 -> /mnt/d/wao2/wao_claw_20260413)
  const toWslPath = (winPath) => {
    const normalized = winPath.replace(/\\/g, '/');
    const match = normalized.match(/^([A-Za-z]):(.*)$/);
    if (match) {
      return `/mnt/${match[1].toLowerCase()}${match[2]}`;
    }
    return normalized;
  };
  
  const wslRootDir = toWslPath(rootDir);
  const openclawSrc = path.resolve(rootDir, '..', 'openclaw');
  const wslOpenclawSrc = toWslPath(openclawSrc);
  
  console.log(`[run-build-openclaw-runtime] Using WSL to build OpenClaw for ${targetId}`);
  
  // Set CI=true to avoid interactive prompts
  // Set NODE_OPTIONS to increase memory limit for release-check (8GB)
  // Set OPENCLAW_SKIP_RELEASE_CHECK=1 to skip the memory-intensive release:check
  const wslEnv = { ...process.env, CI: 'true', NODE_OPTIONS: '--max-old-space-size=8192', OPENCLAW_SKIP_RELEASE_CHECK: '1' };
  
  const result = spawnSync('wsl', ['-d', 'Ubuntu-24.04', '-e', 'bash', '-c', 
    `cd ${wslRootDir} && export OPENCLAW_SKIP_RELEASE_CHECK=1 && export NODE_OPTIONS='--max-old-space-size=8192' && export CI=true && OPENCLAW_SRC=${wslOpenclawSrc} bash scripts/build-openclaw-runtime.sh ${targetId}`], {
    cwd: rootDir,
    env: wslEnv,
    stdio: 'inherit',
  });
  
  if (typeof result.status === 'number') {
    process.exit(result.status);
  }
  process.exit(1);
}

const bashExecutable = resolveBashExecutable(rootDir);
if (!bashExecutable) {
  console.error('[run-build-openclaw-runtime] bash is required but not found.');
  process.exit(1);
}

const env = { ...process.env };

// Use a relative path so bash never sees Windows drive-letter paths like
// "D:/..." which can fail when invoked through nested npm/cmd.exe chains.
const scriptPath = 'scripts/build-openclaw-runtime.sh';
const result = spawnSync(bashExecutable, [scriptPath, targetId], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

if (typeof result.status === 'number') {
  process.exit(result.status);
}

process.exit(1);
