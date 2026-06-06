/**
 * 开机自启动管理器
 * 
 * 本模块管理应用的开机自启动功能，包括：
 * - 查询当前开机自启动状态
 * - 启用/禁用开机自启动
 * - 检测当前是否为开机自启动启动
 * 
 * 兼容 macOS 和 Windows 平台，处理各平台的差异：
 * - macOS: 使用 openAsHidden 实现自启后隐藏窗口
 * - Windows: 通过命令行参数 --auto-launched 标记自启动
 */

import { app } from 'electron';

/**
 * 获取开机自启动当前状态
 * 
 * 注意事项：
 * - Windows 平台必须传入与 setLoginItemSettings 相同的 args 参数，
 *   否则 openAtLogin 会与空数组比较，导致返回 false
 * 
 * @returns 是否启用开机自启动，获取失败时返回 false
 */
export function getAutoLaunchEnabled(): boolean {
  try {
    // Windows: 必须传入与 setLoginItemSettings 相同的参数，
    // 否则 openAtLogin 默认会与 [] 比较，无法匹配已注册的 ['--auto-launched']，返回 false
    const settings = app.getLoginItemSettings({
      args: ['--auto-launched'],
    });
    return settings.openAtLogin;
  } catch (error) {
    console.error('Failed to get auto-launch settings:', error);
    return false;
  }
}

/**
 * 设置开机自启动状态
 * 
 * 平台差异处理：
 * - macOS: 设置 openAsHidden 为 true，实现自启后窗口隐藏（M 芯片和 Intel 均兼容）
 * - Windows: 通过 args 参数传递 --auto-launched 命令行参数，用于标记自启动
 * 
 * @param enabled - 是否启用开机自启动
 * @throws 设置失败时抛出错误
 */
export function setAutoLaunchEnabled(enabled: boolean): void {
  const isMac = process.platform === 'darwin';

  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      // macOS: 自启后窗口不显示，M芯片和Intel均兼容
      openAsHidden: isMac ? enabled : false,
      // Windows: 通过命令行参数标记自启动
      args: enabled ? ['--auto-launched'] : [],
    });
  } catch (error) {
    console.error('Failed to set auto-launch settings:', error);
    throw error;
  }
}

/**
 * 检测当前是否为开机自启动启动
 * 
 * 平台检测逻辑：
 * - macOS: 通过 wasOpenedAtLogin 判断
 * - Windows: 检查命令行参数是否包含 --auto-launched
 * 
 * @returns 当前是否为开机自启动，检测失败时返回 false
 */
export function isAutoLaunched(): boolean {
  try {
    if (process.platform === 'darwin') {
      const settings = app.getLoginItemSettings();
      return settings.wasOpenedAtLogin || false;
    }
    // Windows: 检查命令行参数
    return process.argv.includes('--auto-launched');
  } catch (error) {
    console.error('Failed to check auto-launch status:', error);
    return false;
  }
}
