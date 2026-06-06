import React, { useEffect, useState } from 'react';
import ConnectXy from '../icons/ConnectXy';
import ProtocolModal from './ProtocolModal';
import { i18nService } from '../../services/i18n';

const PowerNode: React.FC = () => {
  const [showProtocolModal, setShowProtocolModal] = useState(false);
  const [isGatewayRunning, setIsGatewayRunning] = useState(false);
  const [isWsConnected, setIsWsConnected] = useState(false);
  const [isAppConnected, setIsAppConnected] = useState(false);

  useEffect(() => {
    let disposed = false;
    const unsubscribeWsState = window.electron.onWsState((state) => {
      if (disposed) return;
      setIsWsConnected(!!state?.connectedNo);
    });

    void window.electron.getWsConnectedNo().then((no) => {
      if (disposed) return;
      setIsWsConnected(!!(typeof no === 'string' && no.trim()));
    });

    const updateGatewayStatus = (status?: { phase?: string } | null) => {
      if (disposed) return;
      setIsGatewayRunning(status?.phase === 'running');
    };

    void window.electron.openclaw.engine.getStatus().then((result) => {
      if (!result?.success) {
        updateGatewayStatus(null);
        return;
      }
      updateGatewayStatus(result.status);
    });

    const unsubscribeEngineProgress = window.electron.openclaw.engine.onProgress((status) => {
      updateGatewayStatus(status);
    });

    // 定时检查客户端在线状态
    const checkClientOnline = async () => {
      if (!isWsConnected) {
        setIsAppConnected(false);
        return;
      }

      // 直接从 electron store 获取 access_key（这是最可靠的来源）
      const accessKey = await window.electron.store.get('wao_access_key').catch(() => null);
      
      console.log('[Protocol] check_client_online:', { 
        accessKey: accessKey,
        isWsConnected 
      });

      // 发送 check_client_online 请求，需要包含 access_key 和 type
      window.electron.wsSend({
        request_id: `check_${Date.now()}`,
        cmd: 'check_client_online',
        params: {
          access_key: accessKey || '',
          type: 'app',
        },
      });
    };

    // 监听 check_client_online_result 响应
    const unsubscribeWsEvent = window.electron.onWsEvent((event) => {
      if (disposed) return;
      
      if (event.type === 'message') {
        const data = event.data as Record<string, unknown>;
        if (data.cmd === 'check_client_online_result') {
          const params = data.params as Record<string, unknown> | undefined;
          const online = params?.online === true;
          setIsAppConnected(online);
          console.log('[Protocol] Client online status:', online);
        }
      }
    });

    // 首次检查
    checkClientOnline();

    // 定时检查（每 5 秒）
    const checkInterval = setInterval(checkClientOnline, 5000);

    return () => {
      disposed = true;
      clearInterval(checkInterval);
      unsubscribeWsState();
      unsubscribeEngineProgress();
      unsubscribeWsEvent();
    };
  }, [isWsConnected]);

  return (
    <>
      <div
        className="w-2/5 cursor-pointer h-8 items-center bg-white space-y-3 rounded-lg p-1.5 mb-2 ring-1 ring-gray-900/5 hover:bg-gray-900/5 hover:ring-sky-100/5 dark:bg-white/5 dark:ring-white/10"
        onClick={() => setShowProtocolModal(true)}
      >
        <div className="w-full">
          <div className='text-xs flex align-center justify-center'><ConnectXy className="h-4 w-4 mr-1" />{i18nService.t('communicationProtocol')}</div>
          <div className='flex justify-between gap-1'>
            <div className={`h-[4px] mt-1 w-1/3 rounded ${isGatewayRunning ? 'bg-green-500' : 'bg-red-500'}`}></div>
            <div className={`h-[4px] mt-1 w-1/3 rounded ${isWsConnected ? 'bg-green-500' : 'bg-red-500'}`}></div>
            <div className={`h-[4px] mt-1 w-1/3 rounded ${isAppConnected ? 'bg-green-500' : 'bg-red-500'}`}></div>
          </div>
        </div>
      </div>
      <ProtocolModal show={showProtocolModal} onClose={() => setShowProtocolModal(false)} />
    </>
  );
};
export default PowerNode;
