import { ShieldCheckIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import {
  CoworkToolSecurityMode,
  type CoworkToolSecurityMode as CoworkToolSecurityModeValue,
} from '../../../common/coworkToolSecurityMode';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { selectCoworkConfig } from '../../store/selectors/coworkSelectors';
import Modal from '../common/Modal';

interface CoworkToolModeControlProps {
  className?: string;
}

const TOOL_MODE_OPTIONS: Array<{
  value: CoworkToolSecurityModeValue;
  titleKey: string;
  descriptionKey: string;
}> = [
  {
    value: CoworkToolSecurityMode.Safe,
    titleKey: 'coworkToolModeSafeTitle',
    descriptionKey: 'coworkToolModeSafeDescription',
  },
  {
    value: CoworkToolSecurityMode.Cautious,
    titleKey: 'coworkToolModeCautiousTitle',
    descriptionKey: 'coworkToolModeCautiousDescription',
  },
  {
    value: CoworkToolSecurityMode.Open,
    titleKey: 'coworkToolModeOpenTitle',
    descriptionKey: 'coworkToolModeOpenDescription',
  },
];

const getGuardBadgeClassName = (mode: CoworkToolSecurityModeValue) => {
  if (mode === CoworkToolSecurityMode.Open) {
    return {
      button: 'border-red-500 dark:border-red-400 hover:bg-red-50 dark:hover:bg-red-900/20',
      icon: 'text-red-600 dark:text-red-300',
      text: 'text-red-600 dark:text-red-300',
    };
  }

  if (mode === CoworkToolSecurityMode.Cautious) {
    return {
      button: 'border-amber-300 dark:border-amber-200 hover:bg-amber-50 dark:hover:bg-amber-900/20',
      icon: 'text-amber-500 dark:text-amber-300',
      text: 'text-amber-500 dark:text-amber-300',
    };
  }

  return {
    button: 'border-green-600 dark:border-green-400 hover:bg-green-50 dark:hover:bg-green-900/20',
    icon: 'text-green-600 dark:text-green-400',
    text: 'text-green-600 dark:text-green-400',
  };
};

const getGuardBadgeLabelKey = (mode: CoworkToolSecurityModeValue) => {
  if (mode === CoworkToolSecurityMode.Open) {
    return 'coworkToolModeOpenTitle';
  }

  if (mode === CoworkToolSecurityMode.Cautious) {
    return 'coworkToolModeCautiousTitle';
  }

  return 'lobsterGuardEnabled';
};

const CoworkToolModeControl: React.FC<CoworkToolModeControlProps> = ({ className = '' }) => {
  const config = useSelector(selectCoworkConfig);
  const currentToolMode = config.toolSecurityMode || CoworkToolSecurityMode.Safe;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [selectedToolMode, setSelectedToolMode] = useState<CoworkToolSecurityModeValue>(currentToolMode);

  useEffect(() => {
    setSelectedToolMode(currentToolMode);
  }, [currentToolMode]);

  const guardBadgeClassName = getGuardBadgeClassName(currentToolMode);
  const guardBadgeLabelKey = getGuardBadgeLabelKey(currentToolMode);
  const shouldShowGuardIcon = currentToolMode === CoworkToolSecurityMode.Safe;

  const handleClose = () => {
    if (isSaving) return;
    setIsModalOpen(false);
  };

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      await coworkService.updateConfig({ toolSecurityMode: selectedToolMode });
      setIsModalOpen(false);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setIsModalOpen(true)}
        className={`flex items-center gap-1.5 px-2.5 py-1 cursor-pointer border rounded-full transition-colors ${guardBadgeClassName.button} ${className}`.trim()}
      >
        {shouldShowGuardIcon && (
          <ShieldCheckIcon className={`h-3.5 w-3.5 ${guardBadgeClassName.icon}`} />
        )}
        <span className={`text-xs whitespace-nowrap ${guardBadgeClassName.text}`}>
          {i18nService.t(guardBadgeLabelKey)}
        </span>
      </button>

      <Modal
        isOpen={isModalOpen}
        onClose={handleClose}
        overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
        className="w-full max-w-lg rounded-xl border border-border bg-background p-5 shadow-2xl"
      >
        <h3 className="text-base font-semibold text-primary">
          {i18nService.t('coworkToolModeModalTitle')}
        </h3>
        <p className="mt-1 text-sm text-secondary">
          {i18nService.t('coworkToolModeModalSubtitle')}
        </p>
        <div className="mt-4 space-y-2">
          {TOOL_MODE_OPTIONS.map((option) => {
            const checked = selectedToolMode === option.value;
            return (
              <label
                key={option.value}
                className={`block rounded-lg border p-3 cursor-pointer transition-colors ${
                  checked
                    ? 'border-green-500 bg-green-50 dark:bg-green-900/20'
                    : 'border-border hover:bg-surface-raised'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="tool-security-mode"
                    checked={checked}
                    onChange={() => setSelectedToolMode(option.value)}
                    className="mt-1 h-4 w-4 text-green-600 border-border focus:ring-green-500"
                  />
                  <div>
                    <div className="text-sm font-medium text-primary">
                      {i18nService.t(option.titleKey)}
                    </div>
                    <div className="mt-1 text-xs text-secondary">
                      {i18nService.t(option.descriptionKey)}
                    </div>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={isSaving}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-secondary hover:bg-surface-raised transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {i18nService.t('cancel')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="rounded-md bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? i18nService.t('saving') : i18nService.t('save')}
          </button>
        </div>
      </Modal>
    </>
  );
};

export default CoworkToolModeControl;
