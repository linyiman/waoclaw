import { Tray, Menu, nativeImage, BrowserWindow, app } from 'electron';
import * as path from 'path';
import log from 'electron-log';

export class TrayManager {
  private tray: Tray | null = null;
  private mainWindow: BrowserWindow;
  private quitCallback: () => void;

  constructor(mainWindow: BrowserWindow, quitCallback: () => void) {
    this.mainWindow = mainWindow;
    this.quitCallback = quitCallback;
    this.createTray();
  }

  private createTray(): void {
    const iconPath = app.isPackaged ? path.join(process.resourcesPath, 'Icon.png') : path.join(app.getAppPath(), 'Icon.png');

    let icon: Electron.NativeImage;
    try {
      icon = nativeImage.createFromPath(iconPath);
      if (icon.isEmpty()) {
        icon = nativeImage.createEmpty();
      }
    } catch {
      icon = nativeImage.createEmpty();
    }

    this.tray = new Tray(icon);
    this.tray.setToolTip('WaoClaw');

    this.updateContextMenu('stopped');

    this.tray.on('double-click', () => {
      this.showWindow();
    });

    log.info('Tray created');
  }

  updateContextMenu(status: 'running' | 'stopped' | 'error'): void {
    if (!this.tray) return;

    const statusText = status === 'running' ? '运行中' : status === 'error' ? '错误' : '已停止';
    const statusEmoji = status === 'running' ? '🟢' : status === 'error' ? '🔴' : '⚪';

    const contextMenu = Menu.buildFromTemplate([
      {
        label: '打开 WaoClaw',
        click: () => this.showWindow(),
      },
      { type: 'separator' },
      {
        label: `Gateway 状态: ${statusEmoji} ${statusText}`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: '重新启动 Gateway',
        enabled: status === 'running',
        click: () => {
          this.mainWindow.webContents.send('tray:restart-gateway');
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          this.quitCallback();
        },
      },
    ]);

    this.tray.setContextMenu(contextMenu);
  }

  private showWindow(): void {
    if (this.mainWindow) {
      this.mainWindow.show();
      this.mainWindow.focus();
    }
  }

  destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
