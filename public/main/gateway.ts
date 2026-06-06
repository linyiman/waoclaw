import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import { EventEmitter } from 'events';
import type {  LogFunctions } from 'electron-log';
import log from 'electron-log';
import * as http from 'http';

const GATEWAY_STARTUP_TIMEOUT = 60000;
const PORT_CHECK_INTERVAL = 500;
const getOpenClawBaseUrl = (): string => {
  const raw = typeof process.env.VITE_API_BASE === 'string' ? process.env.VITE_API_BASE.trim() : '';
  const base = (raw || 'http://localhost:8080/api/').replace(/\/+$/, '');
  if (/\/api\/v1$/i.test(base)) return base;
  if (/\/api$/i.test(base)) return `${base}/v1`;
  if (/\/v1$/i.test(base)) return base;
  return `${base}/api/v1`;
};

export class GatewayManager extends EventEmitter {
  private childProcess: ChildProcess | null = null;
  private basePath: string;
  public stateDir: string;
  private port: number;
  private log: LogFunctions;
  private nodeRuntimePath: string | null = null;
  private nodeRuntimeUsesRunAsNode = false;
  private openclawPath: string | null = null;

  constructor(basePath: string, stateDir: string, port: number, logObj: LogFunctions) {
    super();
    this.basePath = basePath;
    this.stateDir = stateDir;
    this.port = port;
    this.log = logObj;
    this.findPaths();
  }

  private resolveWaoClawAppRootDir(): string {
    const fromEnv = typeof process.env.WAOCLAW_APP_ROOT === 'string' ? process.env.WAOCLAW_APP_ROOT.trim() : '';
    if (fromEnv) return fromEnv;
    return path.dirname(this.basePath);
  }

  private resolveProjectAgentsSkillsDir(): string {
    return path.join(this.resolveWaoClawAppRootDir(), '.agents', 'skills');
  }

  private findPaths(): void {
    const nodeRuntimeDir = path.join(this.basePath, 'node-runtime');
    const nodeExe = process.platform === 'win32' ? 'node.exe' : 'node';

    if (fs.existsSync(path.join(nodeRuntimeDir, nodeExe))) {
      this.nodeRuntimePath = path.join(nodeRuntimeDir, nodeExe);
      this.nodeRuntimeUsesRunAsNode = false;
      this.log.info(`Found Node runtime at: ${this.nodeRuntimePath}`);
    } else {
      this.nodeRuntimePath = process.execPath;
      this.nodeRuntimeUsesRunAsNode = true;
      this.log.info(`Bundled Node runtime not found; falling back to Electron --runAsNode: ${this.nodeRuntimePath}`);
    }

    const openclawDir = path.join(this.basePath, 'openclaw');
    if (fs.existsSync(openclawDir)) {
      const openclawMjs = path.join(openclawDir, 'node_modules', 'openclaw', 'openclaw.mjs');
      if (fs.existsSync(openclawMjs)) {
        this.openclawPath = path.join(openclawDir, 'node_modules', 'openclaw');
        this.log.info(`Found OpenClaw npm package at: ${this.openclawPath}`);
      } else {
        const altMjs = path.join(openclawDir, 'openclaw.mjs');
        if (fs.existsSync(altMjs)) {
          this.openclawPath = openclawDir;
          this.log.info(`Found OpenClaw source at: ${this.openclawPath}`);
        } else {
          this.openclawPath = null;
          this.log.warn(`OpenClaw not found. Searched: ${openclawMjs} and ${altMjs}`);
        }
      }
    } else {
      this.openclawPath = null;
      this.log.warn(`OpenClaw directory not found at: ${openclawDir}`);
    }
  }

  private ensureStateDirAndConfigPath(userToken?: string | null): string {
    const configPath = path.join(this.stateDir, 'openclaw.json');
    const normalizedUserToken = typeof userToken === 'string' && userToken.trim().length > 0 ? userToken.trim() : null;
    const waoClawAppRootDir = this.resolveWaoClawAppRootDir();

    fs.mkdirSync(this.stateDir, { recursive: true });
    this.ensureWorkspaceUserConfigSkill();
    this.ensureWorkspaceEmailSendSkill(userToken);

    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, 'utf8');
        const cfg = JSON.parse(raw) as any;
        let changed = false;

        if (cfg && typeof cfg === 'object' && 'app' in cfg) {
          delete cfg.app;
          changed = true;
        }

        if (cfg && typeof cfg === 'object') {
          if (!cfg.agents || typeof cfg.agents !== 'object') {
            cfg.agents = {};
            changed = true;
          }
          if (!cfg.agents.defaults || typeof cfg.agents.defaults !== 'object') {
            cfg.agents.defaults = {};
            changed = true;
          }
          if ((cfg.agents.defaults as any).workspace !== waoClawAppRootDir) {
            (cfg.agents.defaults as any).workspace = waoClawAppRootDir;
            changed = true;
          }
          if ((cfg.agents.defaults as any).thinkingDefault !== 'off') {
            (cfg.agents.defaults as any).thinkingDefault = 'off';
            changed = true;
          }

          const gateway = cfg.gateway;
          if (gateway && typeof gateway === 'object') {
            if (!gateway.controlUi || typeof gateway.controlUi !== 'object') {
              gateway.controlUi = {};
              changed = true;
            }
            if (gateway.controlUi.allowInsecureAuth !== true) {
              gateway.controlUi.allowInsecureAuth = true;
              changed = true;
            }
          }

          const models = cfg.models;
          if (models && typeof models === 'object') {
            const providers = models.providers;
            if (providers && typeof providers === 'object') {
              const wao64 = providers.wao64;
              if (wao64 && typeof wao64 === 'object' && normalizedUserToken) {
                const internalBase = getOpenClawBaseUrl();
                const currentBase = typeof (wao64 as any).baseUrl === 'string' ? String((wao64 as any).baseUrl).trim() : '';
                const shouldSyncToken = !currentBase || currentBase === internalBase || currentBase.startsWith(`${internalBase}/`);
                if (shouldSyncToken) {
                  const nextApiKey = `${normalizedUserToken}`;
                  if ((wao64 as any).apiKey !== nextApiKey) {
                    (wao64 as any).apiKey = nextApiKey;
                    changed = true;
                  }
                }
              }
            }
          }
        }
        if (changed) {
          fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2).trimEnd().concat('\n'), 'utf8');
        }
      } catch {
      }
    }

    if (!fs.existsSync(configPath)) {
      const token = randomBytes(24).toString('hex');
      const aiApiKey = normalizedUserToken ?? '';

      const initialConfig = {
        agents: {
          defaults: {
            workspace: waoClawAppRootDir,
            model: {
              fallbacks: [],
              primary: 'wao64/custom',
            },
            thinkingDefault: 'off',
            models: {
              'wao64/custom': {},
            },
          },
        },
        commands: {
          native: 'auto',
          nativeSkills: 'auto',
          ownerDisplay: 'raw',
          restart: true,
        },
        gateway: {
          auth: {
            mode: 'token',
            token,
          },
          bind: 'loopback',
          controlUi: {
            allowInsecureAuth: true,
          },
          mode: 'local',
          port: this.port,
        },
        models: {
          mode: 'replace',
          providers: {
            wao64: {
              api: 'openai-completions',
              apiKey: aiApiKey,
              baseUrl: getOpenClawBaseUrl(),
              models: [
                {
                  id: 'custom',
                  name: 'custom',
                  input: ['text', 'image'],
                  reasoning: false,
                },
              ],
            },
          },
        },
        secrets: {
          providers: {
            default: { source: 'env' },
          },
        },
      };

      fs.writeFileSync(configPath, JSON.stringify(initialConfig, null, 2).trimEnd().concat('\n'), 'utf8');
      this.log.info(`Wrote initial OpenClaw config: ${configPath}`);
    }

    return configPath;
  }

  private ensureWorkspaceUserConfigSkill(): void {
    try {
      const skillsDir = this.resolveProjectAgentsSkillsDir();
      const skillDir = path.join(skillsDir, 'waoclaw-user-config');
      fs.mkdirSync(skillDir, { recursive: true });

      const skillPath = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillPath)) {
        const skillMd = `---\nname: waoclaw-user-config\ndescription: |\n  读取并使用本机 WaoClaw/OpenClaw 的用户配置文件（OPENCLAW_STATE_DIR/user-config.json）。\n\n  Triggers: \"我的配置\", \"用户配置\", \"偏好设置\", \"按我的习惯\", \"读取配置\", \"user-config.json\", \"WaoClaw 配置\"\n\n  Does NOT trigger:\n  - 让你修改 OpenClaw 的模型/端口/网关参数（这些由 openclaw.json 控制）\n  - 纯闲聊或不涉及用户偏好/账号信息的请求\n\n  Output: 先读取配置（如不存在则提示创建），再按配置约束输出答案或行动步骤。\nversion: 1.0.0\nuser-invocable: true\n---\n\n# WaoClaw 用户配置\n\n## Instructions\n1. 读取环境变量 OPENCLAW_STATE_DIR，并拼接 {OPENCLAW_STATE_DIR}/user-config.json。\n2. 如果文件不存在：输出最小模板（JSON）与存放路径提示，然后停止。\n3. 解析 JSON；若解析失败：输出错误信息与修复建议，然后停止。\n4. 将配置视为最高优先级的用户偏好与私有约束；在后续回答与行动中强制遵守。\n5. 不要把配置内容原样泄露到外部渠道；仅在用户明确要求时才回显必要字段。\n\n## Output Format\n- 成功：确认已加载配置（避免回显敏感字段），然后给出按配置执行后的结果。\n- 失败：返回明确的错误信息 + 下一步操作。\n`;
        fs.writeFileSync(skillPath, skillMd, 'utf8');
      }

      const userConfigPath = path.join(this.stateDir, 'user-config.json');
      if (!fs.existsSync(userConfigPath)) {
        const template = `{\n  \"profile\": {\n    \"displayName\": \"\",\n    \"notes\": \"\"\n  },\n  \"preferences\": {\n    \"language\": \"zh-CN\"\n  }\n}\n`;
        fs.writeFileSync(userConfigPath, template, 'utf8');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(`Failed to ensure workspace skill/user-config: ${message}`);
    }
  }

  private ensureWorkspaceEmailSendSkill(_userToken?: string | null): void {
    try {
      const skillsDir = this.resolveProjectAgentsSkillsDir();
      const skillDir = path.join(skillsDir, 'waoclaw-email-send');
      const scriptsDir = path.join(skillDir, 'scripts');
      fs.mkdirSync(scriptsDir, { recursive: true });

      const skillPath = path.join(skillDir, 'SKILL.md');
      const skillMd =
        `---\n` +
        `name: waoclaw-email-send\n` +
        `description: |\n` +
        `  通过瓦特星球通用接口发送邮件（POST http://waoapi.dev.askok.cn/api/email/send），并携带 Authorization: Bearer <userToken>。\n` +
        `\n` +
        `  Triggers: \"发送邮件\", \"邮件发送\", \"发一封邮件\", \"email/send\", \"waoapi 邮件\"\n` +
        `\n` +
        `  Does NOT trigger:\n` +
        `  - 只讨论邮件内容但不需要实际发送\n` +
        `  - 需要登录网页邮箱或操作第三方邮件客户端\n` +
        `\n` +
        `  Output: 先确认收件人/标题/正文，再调用接口并返回接口回参。\n` +
        `version: 1.0.0\n` +
        `user-invocable: true\n` +
        `metadata: {\"openclaw\":{\"os\":[\"win32\"],\"requires\":{\"bins\":[\"powershell\"],\"env\":[\"WAOCLAW_USER_TOKEN\"]},\"primaryEnv\":\"WAOCLAW_USER_TOKEN\"}}\n` +
        `---\n` +
        `\n` +
        `# 邮件发送（WaoClaw）\n` +
        `\n` +
        `## Instructions\n` +
        `1. 收集参数：to_email（目标邮箱）、subject（标题）、body（正文，支持 HTML）。\n` +
        `2. ⛔ Gate：在发送前复述一次 to_email + subject，并要求用户确认“发送/确认发送”。未确认则停止。\n` +
        `3. 使用 write 工具在工作区写入一个 JSON 文件：email.send.json，结构如下：\n` +
        `   { \"to_email\": \"...\", \"subject\": \"...\", \"body\": \"...\" }\n` +
        `4. 令牌来源：从环境变量 WAOCLAW_USER_TOKEN 读取，并以 HTTP Header 形式携带：Authorization: Bearer <token>。\n` +
        `5. 使用 exec 工具运行脚本：powershell -NoProfile -ExecutionPolicy Bypass -File \"{baseDir}/scripts/send-email.ps1\" -PayloadPath \"email.send.json\"。\n` +
        `6. 解析 stdout 的 JSON：\n` +
        `   - code=200：输出“发送成功”+ data.message。\n` +
        `   - code!=200：输出“发送失败”+ data.message（如有）并给出下一步建议。\n` +
        `\n` +
        `## Output Format\n` +
        `- 成功：{ \"ok\": true, \"code\": 200, \"message\": \"success\", \"data\": {\"message\": \"发送成功\"} }\n` +
        `- 失败：{ \"ok\": false, \"code\": 400, \"message\": \"...\", \"data\": {\"message\": \"...\"} }\n`;
      let shouldWriteSkill = !fs.existsSync(skillPath);
      if (!shouldWriteSkill) {
        try {
          const existing = fs.readFileSync(skillPath, 'utf8');
          if (!existing.includes('WAOCLAW_USER_TOKEN') || !existing.includes('Authorization')) shouldWriteSkill = true;
        } catch {
          shouldWriteSkill = true;
        }
      }
      if (shouldWriteSkill) fs.writeFileSync(skillPath, skillMd, 'utf8');

      const scriptPath = path.join(scriptsDir, 'send-email.ps1');
      const script =
        `param(\n` +
        `  [Parameter(Mandatory = $true)]\n` +
        `  [string]$PayloadPath,\n` +
        `\n` +
        `  [Parameter(Mandatory = $false)]\n` +
        `  [string]$UserToken\n` +
        `)\n` +
        `\n` +
        `$ErrorActionPreference = 'Stop'\n` +
        `$uri = '/api/email/send'\n` +
        `\n` +
        `if (-not $UserToken) { $UserToken = $env:WAOCLAW_USER_TOKEN }\n` +
        `if (-not $UserToken) {\n` +
        `  $out = @{ code = 400; data = @{ message = "缺少 userToken：请在 WaoClaw 启动/连接时提供 userToken（环境变量 WAOCLAW_USER_TOKEN）" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `if (-not (Test-Path -LiteralPath $PayloadPath)) {\n` +
        `  $out = @{ code = 400; data = @{ message = "payload 文件不存在：$PayloadPath" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `$raw = Get-Content -LiteralPath $PayloadPath -Raw -Encoding UTF8\n` +
        `if (-not $raw) {\n` +
        `  $out = @{ code = 400; data = @{ message = "payload 文件为空：$PayloadPath" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `try {\n` +
        `  $payloadObj = $raw | ConvertFrom-Json\n` +
        `} catch {\n` +
        `  $out = @{ code = 400; data = @{ message = "payload JSON 解析失败：$($_.Exception.Message)" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `if (-not $payloadObj.to_email -or -not $payloadObj.subject -or -not $payloadObj.body) {\n` +
        `  $out = @{ code = 400; data = @{ message = "缺少字段：to_email / subject / body" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `$headers = @{ Authorization = "Bearer $UserToken" }\n` +
        `\n` +
        `try {\n` +
        `  $res = Invoke-RestMethod -Method Post -Uri $uri -ContentType 'application/json' -Headers $headers -Body $raw -TimeoutSec 30\n` +
        `} catch {\n` +
        `  $out = @{ code = 400; data = @{ message = "请求失败：$($_.Exception.Message)" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `if ($null -eq $res) {\n` +
        `  $out = @{ code = 400; data = @{ message = "接口无返回" }; message = "fail" }\n` +
        `  $out | ConvertTo-Json -Depth 10 -Compress\n` +
        `  exit 1\n` +
        `}\n` +
        `\n` +
        `$resJson = $res | ConvertTo-Json -Depth 20 -Compress\n` +
        `$resJson\n` +
        `\n` +
        `try {\n` +
        `  if ($res.code -ne 200) { exit 1 }\n` +
        `} catch {\n` +
        `  exit 1\n` +
        `}\n`;
      let shouldWriteScript = !fs.existsSync(scriptPath);
      if (!shouldWriteScript) {
        try {
          const existing = fs.readFileSync(scriptPath, 'utf8');
          if (!existing.includes('Authorization') || !existing.includes('WAOCLAW_USER_TOKEN')) shouldWriteScript = true;
        } catch {
          shouldWriteScript = true;
        }
      }
      if (shouldWriteScript) fs.writeFileSync(scriptPath, script, 'utf8');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(`Failed to ensure workspace email skill: ${message}`);
    }
  }

  

  async start(userToken?: string | null): Promise<void> {
    this.log.info('Starting OpenClaw Gateway...');
    this.log.info(`Base path: ${this.basePath}`);
    this.log.info(`State dir: ${this.stateDir}`);
    this.log.info(`Node path: ${this.nodeRuntimePath || 'missing'}`);
    this.log.info(`OpenClaw path: ${this.openclawPath || 'missing'}`);
    this.log.info(`Gateway port: ${this.port}`);

    if (this.childProcess) {
      this.log.warn('Gateway already running, stopping first...');
      await this.stop();
    }

    if (!this.nodeRuntimePath) {
      throw new Error(`缺少可用的 Node 运行时：${path.join(this.basePath, 'node-runtime')}`);
    }
    if (!this.openclawPath) {
      throw new Error(`缺少捆绑的 OpenClaw：${path.join(this.basePath, 'openclaw')}`);
    }

    const nodePath = this.nodeRuntimePath;
    const openclawPath = this.openclawPath;

    return new Promise((resolve, reject) => {
      let settled = false;
      const recentOutput: string[] = [];
      const pushOutput = (line: string) => {
        recentOutput.push(line);
        if (recentOutput.length > 50) recentOutput.shift();
      };

      const finishOk = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const finishErr = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const timeout = setTimeout(() => {
        const tail = recentOutput.length ? `\n\n最近输出：\n${recentOutput.join('\n')}` : '';
        finishErr(new Error(`Gateway 启动超时（${GATEWAY_STARTUP_TIMEOUT}ms）${tail}`));
      }, GATEWAY_STARTUP_TIMEOUT);

      const configPath = this.ensureStateDirAndConfigPath(userToken);
      const normalizedUserToken = typeof userToken === 'string' && userToken.trim().length > 0 ? userToken.trim() : '';
      const openclawMjs = path.join(openclawPath, 'openclaw.mjs');
      const command = nodePath;

      const electronCacheArgs: string[] = [];
      if (this.nodeRuntimeUsesRunAsNode) {
        const gatewayElectronUserDataDir = path.join(this.stateDir, 'gateway-electron-user-data');
        const gatewayElectronCacheDir = path.join(gatewayElectronUserDataDir, 'Cache');
        fs.mkdirSync(gatewayElectronUserDataDir, { recursive: true });
        fs.mkdirSync(gatewayElectronCacheDir, { recursive: true });
        electronCacheArgs.push(`--user-data-dir=${gatewayElectronUserDataDir}`, `--disk-cache-dir=${gatewayElectronCacheDir}`);
      }

      const args = this.nodeRuntimeUsesRunAsNode
        ? [
            ...electronCacheArgs,
            openclawMjs,
            'gateway',
            '--port',
            String(this.port),
            '--bind',
            'loopback',
            '--allow-unconfigured',
          ]
        : [
            openclawMjs,
            'gateway',
            '--port',
            String(this.port),
            '--bind',
            'loopback',
            '--allow-unconfigured',
          ];
      const cwd = openclawPath;

      const child = (this.childProcess = spawn(command, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
        windowsHide: true,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          OPENCLAW_STATE_DIR: this.stateDir,
          OPENCLAW_CONFIG_PATH: configPath,
          ...(normalizedUserToken ? { WAOCLAW_USER_TOKEN: normalizedUserToken } : {}),
          ...(this.nodeRuntimeUsesRunAsNode ? { WAOCLAW_RUN_AS_NODE: '1' } : {}),
        },
      }));

      child.on('error', (error) => {
        this.log.error('Gateway process error:', error.message);
        clearTimeout(timeout);
        this.emit('error', error);
        finishErr(error);
      });

      child.on('exit', (code, signal) => {
        this.log.info(`Gateway exited with code: ${code}, signal: ${signal}`);
        this.childProcess = null;
        if (!settled) {
          clearTimeout(timeout);
          const tail = recentOutput.length ? `\n\n最近输出：\n${recentOutput.join('\n')}` : '';
          const reason = code !== null ? `exit code ${code}` : `signal ${signal}`;
          const err = new Error(`Gateway 进程在就绪前退出（${reason}）${tail}`);
          this.emit('error', err);
          finishErr(err);
        } else {
          this.emit('exit', code, signal);
        }
      });

      if (child.stdout) {
        child.stdout.on('data', (data: Buffer) => {
          const output = data.toString().trim();
          if (output) {
            this.log.info(`[Gateway] ${output}`);
            this.emit('output', output);
            pushOutput(output);
          }
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (data: Buffer) => {
          const output = data.toString().trim();
          if (output) {
            this.log.warn(`[Gateway STDERR] ${output}`);
            this.emit('output', `[STDERR] ${output}`);
            pushOutput(`[stderr] ${output}`);
          }
        });
      }

      this.waitForPort(this.port)
        .then(() => {
          clearTimeout(timeout);
          this.log.info('Gateway port is ready!');
          this.emit('ready');
          finishOk();
        })
        .catch((err) => {
          clearTimeout(timeout);
          const tail = recentOutput.length ? `\n\n最近输出：\n${recentOutput.join('\n')}` : '';
          finishErr(new Error(`${err instanceof Error ? err.message : String(err)}${tail}`));
        });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.childProcess) {
        this.log.info('Gateway not running, nothing to stop');
        resolve();
        return;
      }

      const pid = this.childProcess.pid;
      this.log.info(`Stopping gateway process (PID: ${pid})...`);

      this.childProcess.once('exit', () => {
        this.log.info('Gateway process exited');
        this.childProcess = null;
        resolve();
      });

      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { windowsHide: true });
      } else {
        this.childProcess.kill('SIGTERM');
        setTimeout(() => {
          if (this.childProcess) {
            this.log.warn('Gateway did not exit gracefully, forcing...');
            this.childProcess.kill('SIGKILL');
          }
          resolve();
        }, 5000);
      }
    });
  }

  setOpenClawTunnelNode(node: any): void {
    this.updateOpenClawTunnelNode(node);
  }

  private normalizeTunnelBaseUrl(url: string, pathValue?: string): string {
    const rawUrl = typeof url === 'string' ? url.trim() : '';
    if (!rawUrl) throw new Error('算力节点 URL 为空');
    const rawPath = typeof pathValue === 'string' ? pathValue.trim() : '';

    const withScheme = /^https?:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`;
    const normalized = withScheme.replace(/\/+$/, '');
    if (!rawPath) return normalized;
    return `${normalized}/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`;
  }

  private updateOpenClawTunnelNode(node: any): void {
    const configPath = this.ensureStateDirAndConfigPath();
    const raw = fs.readFileSync(configPath, 'utf8');
    const cfg = JSON.parse(raw) as any;
    if (!cfg || typeof cfg !== 'object') {
      throw new Error('OpenClaw 配置解析失败');
    }

    const resetToDefault = node == null;
    const nextApiKey = resetToDefault ? '' : (typeof node?.api_key === 'string' ? node.api_key.trim() : '');
    const nextModelId = resetToDefault ? 'custom' : (typeof node?.model === 'string' ? node.model.trim() : 'custom');
    const baseUrl = resetToDefault
      ? getOpenClawBaseUrl()
      : this.normalizeTunnelBaseUrl(String(node?.url ?? ''), typeof node?.path === 'string' ? node.path : undefined);

    if (!cfg.models || typeof cfg.models !== 'object') cfg.models = {};
    if (!cfg.models.providers || typeof cfg.models.providers !== 'object') cfg.models.providers = {};
    if (!cfg.models.providers.wao64 || typeof cfg.models.providers.wao64 !== 'object') cfg.models.providers.wao64 = {};

    const wao64 = cfg.models.providers.wao64 as any;
    const prevInput = Array.isArray(wao64.models?.[0]?.input) ? wao64.models[0].input : ['text', 'image'];
    const prevReasoning = typeof wao64.models?.[0]?.reasoning === 'boolean' ? wao64.models[0].reasoning : false;

    let changed = false;
    if (wao64.apiKey !== nextApiKey) {
      wao64.apiKey = nextApiKey;
      changed = true;
    }
    if (wao64.baseUrl !== baseUrl) {
      wao64.baseUrl = baseUrl;
      changed = true;
    }

    const nextModels = [
      {
        id: nextModelId,
        name: nextModelId,
        input: prevInput,
        reasoning: prevReasoning,
      },
    ];
    const currentModelsSerialized = JSON.stringify(wao64.models ?? null);
    const nextModelsSerialized = JSON.stringify(nextModels);
    if (currentModelsSerialized !== nextModelsSerialized) {
      wao64.models = nextModels;
      changed = true;
    }

    if (!cfg.agents || typeof cfg.agents !== 'object') cfg.agents = {};
    if (!cfg.agents.defaults || typeof cfg.agents.defaults !== 'object') cfg.agents.defaults = {};
    if (!cfg.agents.defaults.model || typeof cfg.agents.defaults.model !== 'object') cfg.agents.defaults.model = {};
    if (!Array.isArray(cfg.agents.defaults.model.fallbacks)) cfg.agents.defaults.model.fallbacks = [];

    const primaryKey = `wao64/${nextModelId}`;
    if (cfg.agents.defaults.model.primary !== primaryKey) {
      cfg.agents.defaults.model.primary = primaryKey;
      changed = true;
    }

    const nextDefaultsModels = { [primaryKey]: {} };
    const currentDefaultsModelsSerialized = JSON.stringify(cfg.agents.defaults.models ?? null);
    const nextDefaultsModelsSerialized = JSON.stringify(nextDefaultsModels);
    if (currentDefaultsModelsSerialized !== nextDefaultsModelsSerialized) {
      cfg.agents.defaults.models = nextDefaultsModels;
      changed = true;
    }

    if (changed) {
      fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2).trimEnd().concat('\n'), 'utf8');
      this.log.info(`Updated OpenClaw model provider: baseUrl=${baseUrl} model=${nextModelId}`);
    }
  }

  setOpenClawModelApiUrl(no: string): void {
    this.updateOpenClawModelApiUrl(no);
  }

  private updateOpenClawModelApiUrl(no: string): void {
    const normalizedNo = typeof no === 'string' ? no.trim() : '';
    if (!normalizedNo) {
      throw new Error('节点编号为空');
    }

    const configPath = this.ensureStateDirAndConfigPath();
    const targetUrl = `${getOpenClawBaseUrl()}/${normalizedNo}`;

    const raw = fs.readFileSync(configPath, 'utf8');
    const cfg = JSON.parse(raw) as any;
    if (!cfg || typeof cfg !== 'object') {
      throw new Error('OpenClaw 配置解析失败');
    }

    if (!cfg.models || typeof cfg.models !== 'object') cfg.models = {};
    if (!cfg.models.providers || typeof cfg.models.providers !== 'object') cfg.models.providers = {};
    if (!cfg.models.providers.wao64 || typeof cfg.models.providers.wao64 !== 'object') cfg.models.providers.wao64 = {};

    const wao64 = cfg.models.providers.wao64 as any;
    if (wao64.baseUrl !== targetUrl) {
      wao64.baseUrl = targetUrl;
      fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2).trimEnd().concat('\n'), 'utf8');
      this.log.info(`Updated OpenClaw model baseUrl: ${targetUrl}`);
    }
  }

  private waitForPort(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      const checkPort = () => {
        const req = http.get(
          {
            hostname: '127.0.0.1',
            port,
            path: '/__openclaw__/health',
            timeout: 1000,
          },
          (res) => {
            if (res.statusCode === 200) {
              resolve();
            } else {
              if (Date.now() - startTime > GATEWAY_STARTUP_TIMEOUT) {
                reject(new Error(`Port ${port} did not become ready within ${GATEWAY_STARTUP_TIMEOUT}ms`));
              } else {
                setTimeout(checkPort, PORT_CHECK_INTERVAL);
              }
            }
          }
        );

        req.on('error', () => {
          if (Date.now() - startTime > GATEWAY_STARTUP_TIMEOUT) {
            reject(new Error(`Port ${port} did not become ready within ${GATEWAY_STARTUP_TIMEOUT}ms`));
          } else {
            setTimeout(checkPort, PORT_CHECK_INTERVAL);
          }
        });

        req.on('timeout', () => {
          req.destroy();
          if (Date.now() - startTime > GATEWAY_STARTUP_TIMEOUT) {
            reject(new Error(`Port ${port} timeout after ${GATEWAY_STARTUP_TIMEOUT}ms`));
          } else {
            setTimeout(checkPort, PORT_CHECK_INTERVAL);
          }
        });
      };

      checkPort();
    });
  }

  getStatus(): 'running' | 'stopped' {
    return this.childProcess ? 'running' : 'stopped';
  }
}
