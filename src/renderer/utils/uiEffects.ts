import { configService } from '../services/config';
import { getSoundSettingsFromConfig } from '../services/soundSettings';

// 获取资源基础路径（兼容开发模式和打包模式）
const getPublicResourceUrl = (path: string): string => {
  if (import.meta.env.DEV) {
    // 开发模式：直接使用绝对路径
    return path;
  }
  // 生产模式：使用相对路径，确保资源能正确加载
  return `./${path.replace(/^\//, '')}`;
};

// 音频引用，用于播放提示音
let taskAudioRef: HTMLAudioElement | null = null;
let chatDingAudioRef: HTMLAudioElement | null = null;

const toAudioVolume = (volume: number): number => {
  if (Number.isNaN(volume)) return 0.7;
  return Math.max(0, Math.min(1, volume / 100));
};

/**
 * 播放提示音
 */
export const playHintMelody = (): void => {
  const soundSettings = getSoundSettingsFromConfig(configService.getConfig());
  if (!soundSettings.enabled || !soundSettings.scheduledTaskReminder) {
    return;
  }
  const volume = toAudioVolume(soundSettings.volume);
  if (volume <= 0) {
    return;
  }

  if (!taskAudioRef) {
    taskAudioRef = new Audio(getPublicResourceUrl('/task.mp3'));
    taskAudioRef.preload = 'auto';
  }
  taskAudioRef.volume = volume;
  taskAudioRef.currentTime = 0;
  void taskAudioRef.play().catch(() => {
    // Ignore autoplay blocking errors; user click usually allows playback.
  });
};

/**
 * 播放聊天提示音
 */
export const playChatNotificationDing = (): void => {
  const soundSettings = getSoundSettingsFromConfig(configService.getConfig());
  if (!soundSettings.enabled || !soundSettings.chatNotification) {
    return;
  }
  const volume = toAudioVolume(soundSettings.volume);
  if (volume <= 0) {
    return;
  }

  if (!chatDingAudioRef) {
    chatDingAudioRef = new Audio(getPublicResourceUrl('/ding.mp3'));
    chatDingAudioRef.preload = 'auto';
  }
  chatDingAudioRef.volume = volume;
  chatDingAudioRef.currentTime = 0;
  void chatDingAudioRef.play().catch(() => {
    // Ignore autoplay blocking errors; user hover may be blocked by browser policy.
  });
};

/**
 * 触发全局边框渐变动画效果
 */
export const triggerBorderGradient = (): void => {
  // 移除已存在的边框覆盖层
  const existingOverlay = document.getElementById('global-border-overlay');
  if (existingOverlay) {
    existingOverlay.remove();
  }

  const borderOverlay = document.createElement('div');
  borderOverlay.id = 'global-border-overlay';
  borderOverlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    pointer-events: none;
    z-index: 99999;
    border: 0px solid transparent;
    animation: borderGradient 3s ease-in-out forwards;
  `;

  const style = document.createElement('style');
  style.textContent = `
    @keyframes borderGradient {
      0% { 
        border-color: rgba(99, 102, 241, 0.9);
        box-shadow: 
          inset 0 0 30px rgba(99, 102, 241, 0.7),
          inset 0 0 60px rgba(99, 102, 241, 0.4),
          inset 0 0 90px rgba(99, 102, 241, 0.2);
      }
      20% { 
        border-color: rgba(72, 236, 135, 0.9);
        box-shadow: 
          inset 0 0 30px rgba(72, 236, 88, 0.7),
          inset 0 0 60px rgba(72, 124, 236, 0.4),
          inset 0 0 90px rgba(236, 72, 153, 0.2);
      }
      40% { 
        border-color: rgba(34, 197, 94, 0.9);
        box-shadow: 
          inset 0 0 30px rgba(34, 197, 94, 0.7),
          inset 0 0 60px rgba(34, 197, 94, 0.4),
          inset 0 0 90px rgba(34, 197, 94, 0.2);
      }
      60% { 
        border-color: rgba(251, 146, 60, 0.9);
        box-shadow: 
          inset 0 0 30px rgba(251, 146, 60, 0.7),
          inset 0 0 60px rgba(251, 146, 60, 0.4),
          inset 0 0 90px rgba(251, 146, 60, 0.2);
      }
      80% { 
        border-color: rgba(168, 85, 247, 0.9);
        box-shadow: 
          inset 0 0 30px rgba(168, 85, 247, 0.7),
          inset 0 0 60px rgba(168, 85, 247, 0.4),
          inset 0 0 90px rgba(168, 85, 247, 0.2);
      }
      100% { 
        border-color: transparent;
        box-shadow: none;
      }
    }
  `;

  document.head.appendChild(style);
  document.body.appendChild(borderOverlay);
  playHintMelody();

  setTimeout(() => {
    borderOverlay.remove();
    style.remove();
  }, 3000);
};
