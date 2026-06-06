import { ipcMain, app, BrowserWindow, shell } from 'electron';
import log from 'electron-log';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { GatewayManager } from './gateway.js';
import WebSocket from 'ws';

function tryReadGatewayTokenFromConfig(configPath: string): string | null {
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const gateway = (parsed as { gateway?: unknown }).gateway;
    if (!gateway || typeof gateway !== 'object') return null;
    const auth = (gateway as { auth?: unknown }).auth;
    if (!auth || typeof auth !== 'object') return null;
    const token = (auth as { token?: unknown }).token;
    return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
  } catch {
    return null;
  }
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

type OpenClawDeviceIdentity = {
  version?: number;
  deviceId: string;
  publicKeyPem: string;
  privateKeyPem: string;
};

type OpenClawDeviceTokenStore = {
  version: 1;
  deviceId: string;
  tokens: Record<string, { token: string; role: string; scopes: string[]; updatedAtMs: number }>;
};

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function deriveDevicePublicKeyRaw(publicKeyPem: string): Buffer {
  const spki = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' }) as Buffer;
  if (
    spki.length === ED25519_SPKI_PREFIX.length + 32 &&
    spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    return spki.subarray(ED25519_SPKI_PREFIX.length);
  }
  return spki;
}

function fingerprintDevicePublicKey(publicKeyPem: string): string {
  return crypto.createHash('sha256').update(deriveDevicePublicKeyRaw(publicKeyPem)).digest('hex');
}

function loadOrCreateOpenClawDeviceIdentity(stateDir: string): OpenClawDeviceIdentity {
  const identityPath = path.join(stateDir, 'identity', 'device.json');
  try {
    if (fs.existsSync(identityPath)) {
      const raw = fs.readFileSync(identityPath, 'utf8');
      const parsed = JSON.parse(raw) as OpenClawDeviceIdentity;
      if (parsed?.deviceId && parsed.publicKeyPem && parsed.privateKeyPem) {
        const deviceId = fingerprintDevicePublicKey(parsed.publicKeyPem);
        if (deviceId !== parsed.deviceId) {
          const next = { ...parsed, deviceId };
          fs.mkdirSync(path.dirname(identityPath), { recursive: true });
          fs.writeFileSync(identityPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
          return next;
        }
        return parsed;
      }
    }
  } catch {
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity: OpenClawDeviceIdentity = {
    version: 1,
    deviceId: '',
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  identity.deviceId = fingerprintDevicePublicKey(identity.publicKeyPem);
  fs.mkdirSync(path.dirname(identityPath), { recursive: true });
  fs.writeFileSync(identityPath, `${JSON.stringify(identity, null, 2)}\n`, 'utf8');
  return identity;
}

function publicKeyRawBase64UrlFromPem(publicKeyPem: string): string {
  return base64UrlEncode(deriveDevicePublicKeyRaw(publicKeyPem));
}

function buildOpenClawDeviceAuthPayloadV3(params: {
  deviceId: string;
  clientId: string;
  clientMode: string;
  role: string;
  scopes: string[];
  signedAtMs: number;
  token: string | null;
  nonce: string;
  platform: string;
  deviceFamily: string;
}): string {
  return [
    'v3',
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    params.scopes.join(','),
    String(params.signedAtMs),
    params.token ?? '',
    params.nonce,
    params.platform,
    params.deviceFamily,
  ].join('|');
}

function signOpenClawDevicePayload(privateKeyPem: string, payload: string): string {
  const key = crypto.createPrivateKey(privateKeyPem);
  return base64UrlEncode(crypto.sign(null, Buffer.from(payload, 'utf8'), key));
}

function readOpenClawDeviceToken(stateDir: string, deviceId: string, role: string): string | null {
  const deviceAuthPath = path.join(stateDir, 'identity', 'device-auth.json');
  try {
    if (!fs.existsSync(deviceAuthPath)) return null;
    const raw = fs.readFileSync(deviceAuthPath, 'utf8');
    const parsed = JSON.parse(raw) as OpenClawDeviceTokenStore;
    if (parsed?.version !== 1 || parsed.deviceId !== deviceId || !parsed.tokens || typeof parsed.tokens !== 'object') return null;
    const entry = parsed.tokens[role];
    return entry && typeof entry.token === 'string' && entry.token.trim().length > 0 ? entry.token.trim() : null;
  } catch {
    return null;
  }
}

function storeOpenClawDeviceToken(stateDir: string, deviceId: string, role: string, token: string, scopes: string[]): void {
  const deviceAuthPath = path.join(stateDir, 'identity', 'device-auth.json');
  let store: OpenClawDeviceTokenStore = {
    version: 1,
    deviceId,
    tokens: {},
  };

  try {
    if (fs.existsSync(deviceAuthPath)) {
      const raw = fs.readFileSync(deviceAuthPath, 'utf8');
      const parsed = JSON.parse(raw) as OpenClawDeviceTokenStore;
      if (parsed?.version === 1 && parsed.deviceId === deviceId && parsed.tokens && typeof parsed.tokens === 'object') {
        store = parsed;
      }
    }
  } catch {
  }

  store.tokens[role] = {
    token,
    role,
    scopes: scopes.filter((scope) => typeof scope === 'string'),
    updatedAtMs: Date.now(),
  };

  fs.mkdirSync(path.dirname(deviceAuthPath), { recursive: true });
  fs.writeFileSync(deviceAuthPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}

export function registerIpcHandlers(
  getGatewayManager: () => GatewayManager | null,
  gatewayBaseUrl: string,
  openclawStateDir: string,
  getMainWindow: () => BrowserWindow | null,
  startGatewayFn: (userToken?: string | null) => Promise<void>,
  showWindowCallback: () => void
): void {
  ipcMain.handle('app:version', () => {
    return app.getVersion();
  });

  ipcMain.handle('app:brandIcon', () => {
    const iconPath = app.isPackaged ? path.join(process.resourcesPath, 'Icon.png') : path.join(app.getAppPath(), 'Icon.png');
    try {
      const buf = fs.readFileSync(iconPath);
      return `data:image/png;base64,${buf.toString('base64')}`;
    } catch {
      return '';
    }
  });

  ipcMain.handle('app:quit', () => {
    app.isQuitting = true;
    app.quit();
  });

  ipcMain.handle('app:show', () => {
    showWindowCallback();
  });

  ipcMain.handle('gateway:status', () => {
    return getGatewayManager()?.getStatus() ?? 'stopped';
  });

  ipcMain.handle('gateway:url', () => {
    return gatewayBaseUrl;
  });

  ipcMain.handle('gateway:chatUrl', () => {
    const configPath = path.join(openclawStateDir, 'openclaw.json');
    const token = tryReadGatewayTokenFromConfig(configPath);
    const session = 'agent%3Amain%3Amain';

    if (token) {
      return `${gatewayBaseUrl}/chat?session=${session}&token=${encodeURIComponent(token)}`;
    }
    return `${gatewayBaseUrl}/chat?session=${session}`;
  });

  ipcMain.handle('gateway:openUi', async () => {
    const win = getMainWindow();
    if (!win) return { success: false, error: 'Main window not ready' };

    try {
      const configPath = path.join(openclawStateDir, 'openclaw.json');
      const token = tryReadGatewayTokenFromConfig(configPath);
      const session = 'agent%3Amain%3Amain';

      const chatUrl = token
        ? `${gatewayBaseUrl}/chat?session=${session}&token=${encodeURIComponent(token)}`
        : `${gatewayBaseUrl}/chat?session=${session}`;

      await win.loadURL(chatUrl);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('gateway:restart', async () => {
    const gatewayManager = getGatewayManager();
    if (!gatewayManager) {
      log.warn('Gateway manager not initialized');
      return { success: false, error: 'Gateway manager not initialized' };
    }

    try {
      log.info('Restarting gateway via IPC...');
      await gatewayManager.stop();
      await gatewayManager.start();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error('Failed to restart gateway:', message);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('gateway:stop', async () => {
    const gatewayManager = getGatewayManager();
    if (!gatewayManager) {
      return { success: false, error: 'Gateway manager not initialized' };
    }

    try {
      await gatewayManager.stop();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('gateway:setModelBaseUrl', async (_event, args?: { no?: string }) => {
    const gatewayManager = getGatewayManager();
    if (!gatewayManager) {
      return { success: false, error: 'Gateway manager not initialized' };
    }
    try {
      const no = typeof args?.no === 'string' ? args.no : '';
      gatewayManager.setOpenClawModelApiUrl(no);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('gateway:setTunnelNode', async (_event, args?: { node?: any }) => {
    const gatewayManager = getGatewayManager();
    if (!gatewayManager) {
      return { success: false, error: 'Gateway manager not initialized' };
    }
    try {
      gatewayManager.setOpenClawTunnelNode(args?.node ?? null);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('oc:clearChatContext', async (_event, args?: { sessionKey?: string }) => {
    try {
      const sessionKey =
        typeof args?.sessionKey === 'string' && args.sessionKey.trim().length > 0 ? args.sessionKey.trim() : 'agent:main:main';
      const parts = sessionKey.split(':');
      const agentId = parts.length >= 2 ? parts[1] : 'main';
      const sessionId = parts.length >= 3 ? parts.slice(2).join(':') : 'main';

      const rm = (p: string) => {
        if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
      };

      const base = path.join(openclawStateDir, 'agents', agentId);
      const candidates = [
        path.join(base, 'sessions', sessionId),
        path.join(base, 'session', sessionId),
        path.join(base, 'runs', sessionId),
        path.join(base, 'threads', sessionId),
        path.join(base, 'history', sessionId),
        path.join(base, sessionId),
        path.join(base, 'sessions', `${sessionId}.json`),
        path.join(base, 'sessions', `${sessionId}.jsonl`),
        path.join(base, `${sessionId}.json`),
        path.join(base, `${sessionId}.jsonl`),
      ];

      for (const p of candidates) rm(p);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });

  ipcMain.handle('gateway:start', async (_event, args?: { userToken?: string | null }) => {
    try {
      const userToken = typeof args?.userToken === 'string' ? args.userToken : null;
      await startGatewayFn(userToken);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { success: false, error: message };
    }
  });


  ipcMain.handle('app:openExternal', (_e, url: string) => {
    return shell.openExternal(url).then(() => ({ success: true })).catch((err: any) => ({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    }));
  });

  let wsClient: WebSocket | null = null;
  let wsPingInterval: NodeJS.Timeout | null = null;

  const stopWsPing = () => {
    if (wsPingInterval) {
      clearInterval(wsPingInterval);
      wsPingInterval = null;
    }
  };

  ipcMain.handle('ws:connect', (event, { url, accessKey, status }) => {
    return new Promise((resolve) => {
      stopWsPing();
      if (wsClient) {
        wsClient.close();
        wsClient = null;
      }

      try {
        const clientType = 'claw';
        log.info(`Connecting WS to ${url} with AccessKey:${accessKey} Status: ${status} ClientType: ${clientType}`);
        wsClient = new WebSocket(url, {
          headers: {
            'AccessKey': accessKey,
            'Status': status,
            'ClientType': clientType
          }
        });

        wsClient.on('open', () => {
          log.info('WS connected');
          const sendPing = () => {
            if (wsClient && wsClient.readyState === WebSocket.OPEN) {
              wsClient.send(JSON.stringify({
                request_id: `ping_${Date.now()}`,
                cmd: 'ping',
                params: {}
              }));
            }
          };
          sendPing(); // Send initial ping
          wsPingInterval = setInterval(sendPing, 10000);
          const win = getMainWindow();
          win?.webContents.send('ws:event', { type: 'open' });
          resolve(true);
        });

        wsClient.on('message', (data) => {
          try {
            const parsed = JSON.parse(data.toString());
            const msg = (parsed as any)?.cmd ? parsed : (parsed as any)?.data;
            if (msg) {
              const win = getMainWindow();
              win?.webContents.send('ws:event', { type: 'message', data: msg });
            }
          } catch (e) {
            log.error('Failed to parse WS message', e);
          }
        });

        wsClient.on('error', (error) => {
          log.error('WS Error:', error);
          const win = getMainWindow();
          win?.webContents.send('ws:event', { type: 'error', error: error.message });
          resolve(false);
        });

        wsClient.on('close', () => {
          log.info('WS closed');
          stopWsPing();
          const win = getMainWindow();
          win?.webContents.send('ws:event', { type: 'close' });
        });
      } catch (e) {
        log.error('WS Connection Error:', e);
        resolve(false);
      }
    });
  });

  ipcMain.handle('ws:disconnect', () => {
    stopWsPing();
    if (wsClient) {
      wsClient.close();
      wsClient = null;
    }
    return true;
  });

  ipcMain.handle('ws:send', (event, data) => {
    if (wsClient && wsClient.readyState === WebSocket.OPEN) {
      try {
        log.info(`WS send: ${JSON.stringify(data)}`);
      } catch {
        log.info('WS send: [unserializable payload]');
      }
      wsClient.send(JSON.stringify(data));
      return true;
    }
    try {
      log.warn(`WS send failed (not connected): ${JSON.stringify(data)}`);
    } catch {
      log.warn('WS send failed (not connected): [unserializable payload]');
    }
    return false;
  });

  type OpenClawResponseFrame = {
    type: 'res';
    id: string;
    ok: boolean;
    payload?: unknown;
    error?: { code?: string; message?: string; details?: unknown };
  };

  type OpenClawEventFrame = {
    type: 'event';
    event: string;
    payload?: unknown;
    seq?: number;
    stateVersion?: unknown;
  };

  const normalizeWsUrl = (base: string): string => {
    try {
      const parsed = new URL(base);
      parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return parsed.toString().replace(/\/+$/, '');
    } catch {
      const trimmed = base.trim().replace(/\/+$/, '');
      if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) return trimmed;
      if (trimmed.startsWith('https://')) return `wss://${trimmed.slice('https://'.length)}`;
      if (trimmed.startsWith('http://')) return `ws://${trimmed.slice('http://'.length)}`;
      return trimmed;
    }
  };

  let ocWsClient: WebSocket | null = null;
  let ocConnectPromise: Promise<boolean> | null = null;
  let ocConnectNonce: string | null = null;
  let ocConnectTimer: NodeJS.Timeout | null = null;
  const ocPending = new Map<
    string,
    {
      resolve: (payload: unknown) => void;
      reject: (err: Error) => void;
      timeout: NodeJS.Timeout | null;
      expectFinal?: boolean;
    }
  >();

  const stopOcConnectTimer = () => {
    if (ocConnectTimer) {
      clearTimeout(ocConnectTimer);
      ocConnectTimer = null;
    }
  };

  const closeOpenClawWs = (reason?: string) => {
    stopOcConnectTimer();
    for (const [, p] of ocPending) {
      if (p.timeout) clearTimeout(p.timeout);
      p.reject(new Error(reason || 'OpenClaw WS 已断开'));
    }
    ocPending.clear();
    ocConnectNonce = null;
    ocConnectPromise = null;
    if (ocWsClient) {
      try {
        ocWsClient.close();
      } catch {
      }
      ocWsClient = null;
    }
  };

  const sendOcToRenderer = (payload: any) => {
    const win = getMainWindow();
    win?.webContents.send('ocws:event', payload);
  };

  const getOpenClawWsStatus = (): 'disconnected' | 'connecting' | 'connected' => {
    if (ocWsClient && ocWsClient.readyState === WebSocket.OPEN && ocConnectNonce) return 'connected';
    if (ocConnectPromise || (ocWsClient && ocWsClient.readyState === WebSocket.CONNECTING)) return 'connecting';
    return 'disconnected';
  };

  const getOpenClawGrantedScopes = (payload: unknown): string[] | null => {
    if (!payload || typeof payload !== 'object') return null;
    const auth = (payload as { auth?: unknown }).auth;
    if (!auth || typeof auth !== 'object') return null;
    const scopes = (auth as { scopes?: unknown }).scopes;
    if (!Array.isArray(scopes)) return null;
    return scopes.filter((scope): scope is string => typeof scope === 'string');
  };

  const ocRequest = async (
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; expectFinal?: boolean }
  ): Promise<unknown> => {
    if (!ocWsClient || ocWsClient.readyState !== WebSocket.OPEN) throw new Error('OpenClaw WS 未连接');
    const id = crypto.randomUUID();
    const frame = { type: 'req', id, method, params };
    const requested =
      typeof opts?.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) ? Math.max(1, Math.floor(opts.timeoutMs)) : 30000;
    const timeoutMs = requested < 120000 ? 120000 : requested;
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ocPending.delete(id);
        reject(new Error(`OpenClaw 请求超时：${method}`));
      }, timeoutMs);
      ocPending.set(id, { resolve, reject, timeout, expectFinal: opts?.expectFinal });
      ocWsClient!.send(JSON.stringify(frame));
    });
  };

  const connectOpenClawWs = async (): Promise<boolean> => {
    if (ocWsClient && ocWsClient.readyState === WebSocket.OPEN && ocConnectNonce) return true;
    if (ocConnectPromise) return ocConnectPromise;

    closeOpenClawWs();
    ocConnectPromise = new Promise((resolve) => {
      const wsUrl = normalizeWsUrl(gatewayBaseUrl || 'http://127.0.0.1:18789');
      const configPath = path.join(openclawStateDir, 'openclaw.json');
      const token = tryReadGatewayTokenFromConfig(configPath);
      const deviceIdentity = loadOrCreateOpenClawDeviceIdentity(openclawStateDir);
      const storedDeviceToken = readOpenClawDeviceToken(openclawStateDir, deviceIdentity.deviceId, 'operator');
      sendOcToRenderer({ type: 'status', status: 'connecting' });

      try {
        ocWsClient = new WebSocket(wsUrl, {
          maxPayload: 25 * 1024 * 1024,
          origin: gatewayBaseUrl || 'http://127.0.0.1:18789',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendOcToRenderer({ type: 'error', error: message });
        ocConnectPromise = null;
        resolve(false);
        return;
      }

      ocWsClient.on('open', () => {
        sendOcToRenderer({ type: 'open' });
        stopOcConnectTimer();
        ocConnectTimer = setTimeout(() => {
          if (!ocConnectNonce) {
            sendOcToRenderer({ type: 'error', error: 'OpenClaw connect.challenge 超时' });
            try {
              ocWsClient?.close(1008, 'connect challenge timeout');
            } catch {
            }
          }
        }, 2000);
      });

      ocWsClient.on('message', async (data) => {
        let parsed: any;
        try {
          parsed = JSON.parse(data.toString());
        } catch {
          return;
        }
        const metaType = parsed && typeof parsed === 'object' ? (parsed as any).type : typeof parsed;
        const metaEvent = parsed && typeof parsed === 'object' ? (parsed as any).event : undefined;
        const metaId = parsed && typeof parsed === 'object' ? (parsed as any).id : undefined;
        log.info(`OpenClaw WS 收到消息: ${JSON.stringify(parsed)}`);
        if (parsed && parsed.type === 'event') {
          const evt = parsed as OpenClawEventFrame;
          if (evt.event === 'connect.challenge') {
            const nonce = (evt.payload as any)?.nonce;
            if (typeof nonce === 'string' && nonce.trim().length > 0) {
              ocConnectNonce = nonce.trim();
              stopOcConnectTimer();
              try {
                const requestedScopes = ['operator.read', 'operator.write'];
                const auth = token ? { token } : storedDeviceToken ? { deviceToken: storedDeviceToken } : undefined;
                const signedAt = Date.now();
                const payload = buildOpenClawDeviceAuthPayloadV3({
                  deviceId: deviceIdentity.deviceId,
                  clientId: 'openclaw-control-ui',
                  clientMode: 'ui',
                  role: 'operator',
                  scopes: requestedScopes,
                  signedAtMs: signedAt,
                  token: auth?.token ?? auth?.deviceToken ?? null,
                  nonce: ocConnectNonce,
                  platform: process.platform,
                  deviceFamily: 'desktop',
                });
                const helloOk = await ocRequest('connect', {
                  minProtocol: 3,
                  maxProtocol: 3,
                  client: {
                    id: 'openclaw-control-ui',
                    displayName: 'WaoClaw',  
                    version: app.getVersion(),
                    platform: process.platform,
                    mode: 'ui',
                    instanceId: crypto.randomUUID(),
                    deviceFamily: 'desktop',
                  },
                  auth,
                  device: {
                    id: deviceIdentity.deviceId,
                    publicKey: publicKeyRawBase64UrlFromPem(deviceIdentity.publicKeyPem),
                    signature: signOpenClawDevicePayload(deviceIdentity.privateKeyPem, payload),
                    signedAt,
                    nonce: ocConnectNonce,
                  },
                  role: 'operator',
                  scopes: requestedScopes,
                });
                const grantedScopes = getOpenClawGrantedScopes(helloOk);
                const helloAuth = helloOk && typeof helloOk === 'object' ? (helloOk as { auth?: unknown }).auth : null;
                const deviceToken =
                  helloAuth && typeof helloAuth === 'object' && typeof (helloAuth as { deviceToken?: unknown }).deviceToken === 'string'
                    ? (helloAuth as { deviceToken: string }).deviceToken.trim()
                    : '';
                if (deviceToken) {
                  storeOpenClawDeviceToken(openclawStateDir, deviceIdentity.deviceId, 'operator', deviceToken, grantedScopes ?? requestedScopes);
                }
                if (
                  grantedScopes &&
                  !grantedScopes.includes('operator.write') &&
                  !grantedScopes.includes('operator.admin')
                ) {
                  const scopeText = grantedScopes.length > 0 ? grantedScopes.join(', ') : '无';
                  throw new Error(`OpenClaw WS 已连接，但设备令牌未获得 operator.write 权限（当前：${scopeText}）`);
                }
                sendOcToRenderer({ type: 'ready', payload: helloOk });
                resolve(true);
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                sendOcToRenderer({ type: 'error', error: message });
                try {
                  ocWsClient?.close(1008, 'connect failed');
                } catch {
                }
                ocConnectPromise = null;
                resolve(false);
              }
            }
            return;
          }

          sendOcToRenderer({ type: 'event', event: evt.event, payload: evt.payload, seq: evt.seq });
          return;
        }

        if (parsed && parsed.type === 'res') {
          const res = parsed as OpenClawResponseFrame;
          const pending = ocPending.get(res.id);
          if (!pending) return;

          if (pending.expectFinal && (res as any)?.payload?.status === 'accepted') return;

          ocPending.delete(res.id);
          if (pending.timeout) clearTimeout(pending.timeout);
          if (res.ok) pending.resolve(res.payload);
          else {
            const code = res.error?.code ? String(res.error.code) : 'UNKNOWN';
            const msg = res.error?.message ? String(res.error.message) : 'unknown error';
            pending.reject(new Error(`${code}: ${msg}`));
          }
        }
      });

      ocWsClient.on('error', (error) => {
        sendOcToRenderer({ type: 'error', error: error.message });
        ocConnectPromise = null;
        resolve(false);
      });

      ocWsClient.on('close', (code, reason) => {
        const reasonText = reason ? reason.toString() : '';
        sendOcToRenderer({ type: 'close', code, reason: reasonText });
        closeOpenClawWs(`OpenClaw WS 关闭（${code}）：${reasonText}`);
      });
    });

    return ocConnectPromise;
  };

  ipcMain.handle('ocws:connect', async () => {
    return await connectOpenClawWs();
  });

  ipcMain.handle('ocws:status', () => {
    return getOpenClawWsStatus();
  });

  ipcMain.handle('ocws:disconnect', async () => {
    closeOpenClawWs('OpenClaw WS 已断开');
    sendOcToRenderer({ type: 'close' });
    return true;
  });

  ipcMain.handle('ocws:chatSend', async (_event, args: { message: string; sessionKey?: string }) => {
    const message = typeof args?.message === 'string' ? args.message : '';
    const sessionKey = typeof args?.sessionKey === 'string' && args.sessionKey.trim().length > 0 ? args.sessionKey.trim() : 'agent:main:main';

    if (!message.trim()) {
      return { ok: false, error: '消息为空' };
    }

    const connected = await connectOpenClawWs();
    if (!connected) return { ok: false, error: 'OpenClaw WS 未连接' };

    try {
      const payload = await ocRequest('chat.send', {
        sessionKey,
        message,
        idempotencyKey: crypto.randomUUID(),
      });
      return { ok: true, payload };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  });

  log.info('IPC handlers registered');
}
