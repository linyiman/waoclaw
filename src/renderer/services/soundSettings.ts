import type { AppConfig } from '../config';

export interface SoundSettingsConfig {
  volume: number;
  enabled: boolean;
  scheduledTaskReminder: boolean;
  chatNotification: boolean;
}

export const DEFAULT_SOUND_SETTINGS: SoundSettingsConfig = {
  volume: 70,
  enabled: true,
  scheduledTaskReminder: true,
  chatNotification: true,
};

const normalizeSoundVolume = (volume: unknown): number => {
  if (typeof volume !== 'number' || Number.isNaN(volume)) {
    return DEFAULT_SOUND_SETTINGS.volume;
  }
  return Math.max(0, Math.min(100, Math.round(volume)));
};

export const normalizeSoundSettings = (
  sound: Partial<SoundSettingsConfig> | undefined,
): SoundSettingsConfig => ({
  volume: normalizeSoundVolume(sound?.volume),
  enabled: sound?.enabled ?? DEFAULT_SOUND_SETTINGS.enabled,
  scheduledTaskReminder: sound?.scheduledTaskReminder ?? DEFAULT_SOUND_SETTINGS.scheduledTaskReminder,
  chatNotification: sound?.chatNotification ?? DEFAULT_SOUND_SETTINGS.chatNotification,
});

export const getSoundSettingsFromConfig = (config: AppConfig): SoundSettingsConfig => (
  normalizeSoundSettings(config.sound)
);
