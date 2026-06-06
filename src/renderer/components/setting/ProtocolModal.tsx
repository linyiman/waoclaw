import React from 'react';
import Modal from '../common/Modal';
import CloseIcon from '../icons/CloseIcon';
import WaoComputingPowerCenter from './WaoComputingPowerCenter';
import ConnectXy from '../icons/ConnectXy';
import { i18nService } from '../../services/i18n';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import EmptyLogin from '../icons/EmptyLogin';



const ProtocolModal: React.FC<{
    show: boolean;
    onClose: () => void;
}> = ({ show, onClose }) => {
    const cachedToken = useSelector((state: RootState) => state.auth.quota?.token ?? null);
    const isLoggedIn = typeof cachedToken === 'string' && cachedToken.trim().length > 0;

    return (
        <Modal
            isOpen={show}
            onClose={onClose}
            overlayClassName="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-6"
            className="modal-content w-full min-w-[580px] max-w-lg mt-10 rounded-2xl border border-border bg-surface shadow-modal overflow-hidden"
        >
            <div className="flex justify-between items-center border-b border-border pl-5">
                <span className="text-secondary flex items-center text-sm justify-center">
                    <ConnectXy className="h-5 w-5 mr-1" />
                    {i18nService.t('waoComputingPowerCenter')}
                </span>
                <div className="p-1 m-3 rounded-lg hover:bg-surface-raised transition-colors cursor-pointer" onClick={onClose}><CloseIcon className="h-4 w-4" /></div>
            </div>

            <div className="px-5 pb-5 flex pt-3 min-h-[600px] overflow-auto">
                {!isLoggedIn ? (
                    <div className="flex flex-col items-center mx-auto justify-center py-12">
                        <EmptyLogin className="w-20 h-20 text-secondary" />
                        <div className="flex flex-col items-center justify-center py-8">
                            <div className="text-lg text-center font-medium text-foreground mb-2">此页面需要登录才能使用</div>
                            <div className="text-xs text-secondary">请先登录您的账号以访问计算资源管理功能</div>
                        </div>
                    </div>
                ) : (
                    <WaoComputingPowerCenter onNodeApplied={onClose} />
                )}
            </div>
        </Modal>
    )
}

export default ProtocolModal;
