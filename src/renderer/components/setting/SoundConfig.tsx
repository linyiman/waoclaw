import React from 'react';
import { i18nService } from '../../services/i18n';
import type { SoundSettingsConfig } from '../../services/soundSettings';

type SoundConfigProps = {
    soundSettings: SoundSettingsConfig;
    onSoundSettingsChange: (next: SoundSettingsConfig) => void;
};

const SoundConfig: React.FC<SoundConfigProps> = ({ soundSettings, onSoundSettingsChange }) => {
    return (
        <div className="space-y-6">
            <div>
                <h4 className="text-sm font-medium text-foreground mb-3">
                    {i18nService.t('soundSettings')}
                </h4>
                <div className="py-3 border-b border-gray-200 dark:border-gray-700/20">
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-sm text-secondary">
                            {i18nService.t('soundVolumeDescription')}
                            <span className="text-xs ml-2 text-secondary w-10 text-right">
                                ({soundSettings.volume}%)
                            </span>
                        </span>
                        <div className="flex items-center gap-2 min-w-[180px]">
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={soundSettings.volume}
                                onChange={(e) => {
                                    const nextVolume = Number.parseInt(e.target.value, 10);
                                    onSoundSettingsChange({
                                        ...soundSettings,
                                        volume: Number.isNaN(nextVolume) ? soundSettings.volume : nextVolume,
                                    });
                                }}
                                className="w-full accent-primary cursor-pointer"
                            />
                            
                        </div>
                    </div>
                </div>
                <div className="py-3 mb-3 border-b border-gray-200 dark:border-gray-700/20">
                    <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-sm text-secondary">
                            {i18nService.t('soundEnabledDescription')}
                        </span>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={soundSettings.enabled}
                            onClick={() => {
                                onSoundSettingsChange({
                                    ...soundSettings,
                                    enabled: !soundSettings.enabled,
                                });
                            }}
                            className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${soundSettings.enabled
                                    ? 'bg-primary'
                                    : 'bg-gray-300 dark:bg-gray-600'
                                }`}
                        >
                            <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${soundSettings.enabled ? 'translate-x-6' : 'translate-x-1'
                                    }`}
                            />
                        </button>
                    </label>
                </div>
                <div className="space-y-3 pd">
                    <label className={`flex items-center justify-between ${soundSettings.enabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                        <span className="text-sm text-secondary">
                            {i18nService.t('scheduledTaskSoundEnabledDescription')}
                        </span>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={soundSettings.scheduledTaskReminder}
                            onClick={() => {
                                if (!soundSettings.enabled) return;
                                onSoundSettingsChange({
                                    ...soundSettings,
                                    scheduledTaskReminder: !soundSettings.scheduledTaskReminder,
                                });
                            }}
                            className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${soundSettings.scheduledTaskReminder && soundSettings.enabled
                                    ? 'bg-primary'
                                    : 'bg-gray-300 dark:bg-gray-600'
                                }`}
                        >
                            <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${soundSettings.scheduledTaskReminder && soundSettings.enabled ? 'translate-x-6' : 'translate-x-1'
                                    }`}
                            />
                        </button>
                    </label>

                    <label className={`flex items-center justify-between ${soundSettings.enabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                        <span className="text-sm text-secondary">
                            {i18nService.t('chatNotificationSoundEnabledDescription')}
                        </span>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={soundSettings.chatNotification}
                            onClick={() => {
                                if (!soundSettings.enabled) return;
                                onSoundSettingsChange({
                                    ...soundSettings,
                                    chatNotification: !soundSettings.chatNotification,
                                });
                            }}
                            className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${soundSettings.chatNotification && soundSettings.enabled
                                    ? 'bg-primary'
                                    : 'bg-gray-300 dark:bg-gray-600'
                                }`}
                        >
                            <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${soundSettings.chatNotification && soundSettings.enabled ? 'translate-x-6' : 'translate-x-1'
                                    }`}
                            />
                        </button>
                    </label>
                </div>
            </div>
        </div>
    );
};

export default SoundConfig;
