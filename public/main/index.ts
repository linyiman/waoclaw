import { app, BrowserWindow, globalShortcut, Menu } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { pathToFileURL } from 'url';
import log from 'electron-log';
import { GatewayManager } from './gateway.js';
import { TrayManager } from './tray.js';
import { registerIpcHandlers } from './ipc.js';

const envRunAsNode = process.env.WAOCLAW_RUN_AS_NODE === '1';
const runAsNodeFlagIndex = process.argv.indexOf('--runAsNode');
const isRunAsNode = envRunAsNode || runAsNodeFlagIndex !== -1;

let mainWindow: BrowserWindow | null = null;
let gatewayManager: GatewayManager | null = null;

declare global {
  namespace Electron {
    interface App {
      isQuitting: boolean;
    }
  }
}

if (isRunAsNode) {
  const argv = process.argv.slice();
  if (runAsNodeFlagIndex !== -1) argv.splice(runAsNodeFlagIndex, 1);
  const scriptIndex = argv.findIndex((value, index) => index >= 1 && !value.startsWith('-'));
  const scriptPath = scriptIndex === -1 ? undefined : argv[scriptIndex];
  if (!scriptPath) {
    process.exitCode = 1;
  } else {
    process.argv = [argv[0], scriptPath, ...argv.slice(scriptIndex + 1)];
    const url = pathToFileURL(scriptPath).href;
    import(url).catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
} else {
  app.isQuitting = false;

  const loadEnvFileIntoProcessEnv = (fileName: string): void => {
    const envPath = app.isPackaged ? path.join(app.getAppPath(), fileName) : path.join(process.cwd(), fileName);
    try {
      if (!fs.existsSync(envPath)) return;
      const raw = fs.readFileSync(envPath, 'utf8');
      for (const originalLine of raw.split(/\r?\n/)) {
        const line = originalLine.trim();
        if (!line || line.startsWith('#')) continue;
        const match = line.match(/^([\w.-]+)\s*=\s*(.*)$/);
        if (!match) continue;
        const key = match[1];
        let value = match[2] ?? '';
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (typeof process.env[key] !== 'string' || process.env[key]!.length === 0) {
          process.env[key] = value;
        }
      }
    } catch {
    }
  };

  loadEnvFileIntoProcessEnv(app.isPackaged ? '.env.production' : '.env.development');

  log.initialize();
  log.transports.file.level = 'info';
  log.transports.console.level = 'debug';

  log.info('=== WaoClaw Starting ===');
  log.info(`App version: ${app.getVersion()}`);
  log.info(`Electron version: ${process.versions.electron}`);
  log.info(`Chrome version: ${process.versions.chrome}`);
  log.info(`Node version: ${process.versions.node}`);

  const isDev = !app.isPackaged;
  const GATEWAY_PORT = 18789;

  let trayManager: TrayManager | null = null;
  let openclawStateDir: string | null = null;
  process.env.WAOCLAW_APP_ROOT = isDev ? process.cwd() : path.dirname(process.execPath);

  const canWriteDir = (dirPath: string): boolean => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      const testFilePath = path.join(dirPath, '.waoclaw_write_test');
      fs.writeFileSync(testFilePath, String(Date.now()), 'utf8');
      fs.unlinkSync(testFilePath);
      return true;
    } catch {
      return false;
    }
  };

  const resolveOpenClawStateDir = (): string => {
    const fallback = path.join(app.getPath('userData'), 'openclaw');
    if (!app.isPackaged) return fallback;
    const exeDir = path.dirname(process.execPath);
    const portable = path.join(exeDir, 'openclaw');
    if (canWriteDir(portable)) return portable;
    return fallback;
  };

  process.on('uncaughtException', (error) => {
    log.error('Uncaught Exception:', error);
    app.quit();
  });

  process.on('unhandledRejection', (reason) => {
    log.error('Unhandled Rejection:', reason);
  });

  const createWindow = async (): Promise<void> => {
    log.info('Creating main window...');

    const appIconPath = app.isPackaged ? path.join(process.resourcesPath, 'Icon.png') : path.join(app.getAppPath(), 'Icon.png');

    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 800,
      minHeight: 600,
      show: false,
      backgroundColor: '#1a1a2e',
      autoHideMenuBar: true,
      icon: appIconPath,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webviewTag: false,
      },
    });

    Menu.setApplicationMenu(null);
    mainWindow.setMenuBarVisibility(false);

    mainWindow.on('ready-to-show', () => {
      log.info('Window ready to show');
      mainWindow?.show();
    });

    mainWindow.on('close', async (event) => {
      if (trayManager && !app.isQuitting) {
        event.preventDefault();
        mainWindow?.hide();
        log.info('Window hidden to tray');
      }
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    if (isDev) {
      log.info('Loading dev URL: http://localhost:5173');
      await mainWindow.loadURL('http://localhost:5173');
      mainWindow.webContents.openDevTools();
    } else {
      const rendererPath = path.join(__dirname, '../renderer/index.html');
      log.info(`Loading file: ${rendererPath}`);
      await mainWindow.loadFile(rendererPath);
    }
  };

  const ensureGatewayManager = (): GatewayManager => {
    const gatewayBasePath = isDev ? path.join(process.cwd(), 'gateway') : path.join(process.resourcesPath, 'gateway');
    if (!openclawStateDir) {
      openclawStateDir = resolveOpenClawStateDir();
      log.info(`OpenClaw stateDir: ${openclawStateDir}`);
    }
    if (!gatewayManager) {
      gatewayManager = new GatewayManager(gatewayBasePath, openclawStateDir, GATEWAY_PORT, log);

      gatewayManager.on('ready', () => {
        log.info('Gateway is ready!');
        if (mainWindow) {
          mainWindow.webContents.send('gateway:ready');
        }
      });

      gatewayManager.on('error', (error: Error) => {
        log.error('Gateway error:', error.message);
        if (mainWindow) {
          mainWindow.webContents.send('gateway:error', error.message);
        }
      });

      gatewayManager.on('output', (data: string) => {
        if (mainWindow) {
          mainWindow.webContents.send('gateway:output', data);
        }
      });
    }
    return gatewayManager;
  };

  const startGateway = async (userToken?: string | null): Promise<void> => {
    log.info('Starting Gateway manager...');

    try {
      const mgr = ensureGatewayManager();
      await mgr.start(userToken);
    } catch (error) {
      log.error('Failed to start gateway:', error);
      throw error;
    }
  };

  app.whenReady().then(async () => {
    log.info('App ready');

    openclawStateDir = resolveOpenClawStateDir();
    log.info(`OpenClaw stateDir: ${openclawStateDir}`);
    ensureGatewayManager();

    registerIpcHandlers(
      () => gatewayManager,
      `http://127.0.0.1:${GATEWAY_PORT}`,
      openclawStateDir,
      () => mainWindow,
      startGateway,
      () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    );

    await createWindow();

    trayManager = new TrayManager(mainWindow!, () => {
      app.isQuitting = true;
      app.quit();
    });

    if (isDev) {
      globalShortcut.register('CommandOrControl+Shift+R', () => {
        mainWindow?.webContents.reload();
      });
    }

    log.info('=== WaoClaw Ready ===');
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (mainWindow === null) {
      createWindow();
    } else {
      mainWindow.show();
    }
  });

  app.on('before-quit', async () => {
    log.info('App quitting...');
    app.isQuitting = true;

    if (gatewayManager) {
      log.info('Stopping gateway...');
      await gatewayManager.stop();
      log.info('Gateway stopped');
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    log.info('=== WaoClaw Exited ===');
  });
}

export { mainWindow, gatewayManager };
