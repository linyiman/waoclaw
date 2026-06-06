/**
 * trayManager.ts - 系统托盘图标和菜单管理
 * 
 * 本模块管理应用程序的系统托盘（System Tray）功能，包括：
 * - 创建和销毁托盘图标
 * - 构建上下文菜单（显示窗口、新建任务、设置、退出）
 * - 处理托盘点击事件（左键显示窗口，右键弹出菜单）
 * - 跨平台图标适配（macOS .png、Windows .ico、Linux .png）
 * - macOS 菜单栏图标尺寸适配（最大 18px 高度）
 * 
 * 托盘菜单项：
 * - 显示窗口：恢复并聚焦主窗口
 * - 新建任务：发送新任务信号到渲染进程
 * - 设置：打开设置页面
 * - 退出：关闭应用程序
 */

import { app, Tray, Menu, nativeImage, BrowserWindow } from 'electron';
import path from 'path';
import { APP_NAME } from './appConstants';
import { t } from './i18n';

/** 托盘图标实例 */
let tray: Tray | null = null;
/** 上下文菜单实例 */
let contextMenu: Menu | null = null;
/** 左键点击事件处理器 */
let clickHandler: (() => void) | null = null;
/** 右键点击事件处理器 */
let rightClickHandler: (() => void) | null = null;

/**
 * 获取托盘图标路径
 * 
 * 图标选择规则：
 * - macOS: tray-icon-mac.png（支持模板图像）
 * - Windows: tray-icon.ico（ICO 格式支持多尺寸）
 * - Linux: tray-icon.png（标准 PNG 格式）
 * 
 * @returns 托盘图标文件路径
 */
function getTrayIconPath(): string {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';

  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'tray');

  if (isMac) {
    return path.join(basePath, 'tray-icon-mac.png');
  }
  if (isWin) {
    return path.join(basePath, 'tray-icon.ico');
  }
  // Linux
  return path.join(basePath, 'tray-icon.png');
}

function getLabels(): { showWindow: string; newTask: string; settings: string; quit: string } {
  return {
    showWindow: t('trayShowWindow'),
    newTask: t('trayNewTask'),
    settings: t('traySettings'),
    quit: t('trayQuit'),
  };
}

function buildContextMenu(getWindow: () => BrowserWindow | null): Menu {
  const labels = getLabels();

  return Menu.buildFromTemplate([
    {
      label: labels.showWindow,
      click: () => {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          if (!win.isVisible()) win.show();
          if (!win.isFocused()) win.focus();
        }
      },
    },
    {
      label: labels.newTask,
      click: () => {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          if (!win.isVisible()) win.show();
          if (!win.isFocused()) win.focus();
          win.webContents.send('app:newTask');
        }
      },
    },
    { type: 'separator' },
    {
      label: labels.settings,
      click: () => {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          if (!win.isVisible()) win.show();
          if (!win.isFocused()) win.focus();
          win.webContents.send('app:openSettings');
        }
      },
    },
    { type: 'separator' },
    {
      label: labels.quit,
      click: () => {
        app.quit();
      },
    },
  ]);
}

export function createTray(getWindow: () => BrowserWindow | null): Tray {
  if (tray) {
    return tray;
  }

  const iconPath = getTrayIconPath();
  let icon = nativeImage.createFromPath(iconPath);

  if (process.platform === 'darwin') {
    icon.setTemplateImage(false);
    // Keep the tray icon within macOS menu bar bounds.
    if (icon.getSize().height > 18) {
      icon = icon.resize({ height: 18 });
      icon.setTemplateImage(false);
    }
  }

  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);

  contextMenu = buildContextMenu(getWindow);

  clickHandler = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    if (!win.isFocused()) win.focus();
  };

  rightClickHandler = () => {
    if (contextMenu) {
      tray?.popUpContextMenu(contextMenu);
    }
  };

  tray.on('click', clickHandler);
  tray.on('right-click', rightClickHandler);

  return tray;
}

export function updateTrayMenu(getWindow: () => BrowserWindow | null): void {
  if (!tray) return;
  contextMenu = buildContextMenu(getWindow);
}

export function destroyTray(): void {
  if (tray) {
    if (clickHandler) tray.removeListener('click', clickHandler);
    if (rightClickHandler) tray.removeListener('right-click', rightClickHandler);
    tray.destroy();
    tray = null;
    contextMenu = null;
    clickHandler = null;
    rightClickHandler = null;
  }
}
