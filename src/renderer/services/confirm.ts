export const APP_CONFIRM_EVENT = 'app:confirm' as const;

export type ConfirmVariant = 'primary' | 'danger';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  confirmVariant?: ConfirmVariant;
}

interface ConfirmDialogEventDetail extends ConfirmDialogOptions {
  resolve: (confirmed: boolean) => void;
}

export function showConfirm(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const detail: ConfirmDialogEventDetail = {
      ...options,
      resolve,
    };
    window.dispatchEvent(new CustomEvent<ConfirmDialogEventDetail>(APP_CONFIRM_EVENT, { detail }));
  });
}

export type { ConfirmDialogEventDetail };
