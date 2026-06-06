import React from 'react';
import Modal from './Modal';
import type { ConfirmDialogOptions } from '../../services/confirm';
import { i18nService } from '../../services/i18n';

interface GlobalConfirmDialogProps {
  isOpen: boolean;
  options: ConfirmDialogOptions | null;
  onConfirm: () => void;
  onCancel: () => void;
}

const GlobalConfirmDialog: React.FC<GlobalConfirmDialogProps> = ({
  isOpen,
  options,
  onConfirm,
  onCancel,
}) => {
  if (!isOpen || !options) return null;

  const confirmButtonClass = options.confirmVariant === 'danger'
    ? 'bg-red-500 text-white hover:bg-red-600'
    : 'bg-primary text-white hover:bg-primary-hover';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/35"
      className="w-full max-w-sm rounded-2xl bg-background border-border border shadow-modal p-5"
    >
      <h4 className="text-sm font-semibold text-foreground mb-2">
        {options.title}
      </h4>
      <p className="text-sm text-secondary mb-4">
        {options.message}
      </p>
      <div className="flex justify-end gap-3">
        {options.cancelText && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm rounded-lg text-secondary hover:bg-surface-raised transition-colors border border-border"
          >
            {options.cancelText ?? i18nService.t('cancel')}
          </button>
        )}
        <button
          type="button"
          onClick={onConfirm}
          className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${confirmButtonClass}`}
        >
          {options.confirmText ?? i18nService.t('taskFormLeave')}
        </button>
      </div>
    </Modal>
  );
};

export default GlobalConfirmDialog;
