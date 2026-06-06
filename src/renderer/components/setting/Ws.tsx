import React from 'react';
import { useSelector } from 'react-redux';

import type { WaoGroupListsResponse } from '../../api';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import type { ConnectedGroup } from '../../store/slices/authSlice';
import DisconnectIcon from '../icons/Disconnect';
import EmptyEmpty from '../icons/EmptyEmpty';
import RefreshIcon from '../icons/Refresh';

type GroupItem = {
  no?: string;
  name?: string;
  ws_server?: string;
  created_at?: string;
  last_ping_at?: string;
  status?: {
    code?: string;
    value?: string;
  };
};

interface WsProps {
  connectedNo: string | null;
  connectingNo: string | null;
  closeRefreshTick: number;
  errorMessage: string;
  loading: boolean;
  groupListResponse: WaoGroupListsResponse | null;
  runningGroups: GroupItem[];
  onRefresh: () => void | Promise<void>;
  onDisconnect: () => void | Promise<void>;
  onConnect: (group: GroupItem) => void | Promise<void>;
}

const Ws: React.FC<WsProps> = ({
  connectedNo,
  connectingNo,
  closeRefreshTick,
  errorMessage,
  loading,
  groupListResponse,
  runningGroups,
  onRefresh,
  onDisconnect,
  onConnect,
}) => {
  const connectedGroup = useSelector((state: RootState) => state.auth.quota?.connectedGroup) as ConnectedGroup | undefined;

  return (
    <div>
      <div className="text-xs text-secondary line-clamp-2 mb-2 mt-5">{i18nService.t('waoGroupList')}</div>
      <div className="rounded-xl border px-4 py-3 border-border">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs text-secondary">{i18nService.t('waoGlobalConnection')}{connectedNo ?? i18nService.t('disconnected')}</span>
          <div className="space-x-2 flex items-center">
            {/* {accessKey && connectedGroup ? (
              <div className="text-xs text-green-600 dark:text-green-400" title={`${connectedGroup.name || connectedGroup.no} - ${accessKey}`}>
                <div>组: {connectedGroup.name || connectedGroup.no || '-'}</div>
                <div>no: {connectedGroup.no || '-'}</div>
                <div>ws: {connectedGroup.ws_server || '-'}</div>
                <div className="truncate">key: {accessKey}</div>
              </div>
            ) : (
              <div className="text-xs text-secondary">-</div>
            )} */}
            <button
              type="button"
              className="text-xs text-primary flex items-center border border-primary rounded-md px-2 py-1 cursor-pointer"
              onClick={() => void onRefresh()}
            >
              <RefreshIcon className="h-4 w-4" /><span className="ml-1">{i18nService.t('refresh')}</span>
            </button>
            <button
              type="button"
              className={`text-xs flex items-center border rounded-md px-2 py-1 ${connectedNo
                ? 'text-red-500 border-red-500 cursor-pointer'
                : 'text-red-300 border-red-300 cursor-not-allowed opacity-60'
                }`}
              onClick={() => void onDisconnect()}
              disabled={!connectedNo}
            >
              <DisconnectIcon className="h-4 w-4" /><span className="ml-1">{i18nService.t('waoDisconnect')}</span>
            </button>
          </div>
        </div>
        <div className="overflow-auto max-h-[150px]">
        {errorMessage && <div className="mb-2 text-sm text-red-500">{errorMessage}</div>}
        {loading ? (
          <div className="space-y-2 animate-pulse" aria-label={i18nService.t('loading')}>
            {[0].map((index) => (
              <div
                className="w-full pl-4 p-2 rounded-xs bg-gray-50 dark:bg-gray-800"
                key={`ws-loading-skeleton-${index}`}
              >
                <div className="flex justify-between items-center">
                  <div className="h-4 w-28 rounded bg-gray-200 dark:bg-gray-700" />
                  <div className="h-3 w-14 rounded bg-gray-200 dark:bg-gray-700" />
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="h-3 w-24 rounded bg-gray-200 dark:bg-gray-700" />
                  <div className="h-3 w-20 rounded bg-gray-200 dark:bg-gray-700" />
                </div>
              </div>
            ))}
          </div>
        ) : !groupListResponse ? (
          <div className="text-sm text-secondary">{i18nService.t('waoNoGroupResponseData')}</div>
        ) : (
          <div className="text-sm text-foreground space-y-1" key={`running-groups-${connectedNo ?? 'none'}-${connectingNo ?? 'none'}-${closeRefreshTick}`}>
            {runningGroups.map((group, index) => {
              const no = typeof group.no === 'string' ? group.no.trim() : '';
              const groupWs = typeof group.ws_server === 'string' ? group.ws_server.trim() : '';
              const connectedGroupWs = typeof connectedGroup?.ws_server === 'string' ? connectedGroup.ws_server.trim() : '';
              const hasActiveConnection = typeof connectedNo === 'string' && connectedNo.trim().length > 0;
              const isConnected = hasActiveConnection && !!groupWs && groupWs === connectedGroupWs;
              const isConnecting = !!no && connectingNo === no;
              const showConnectedMark = (isConnecting || isConnected) && !!groupWs && groupWs === connectedGroupWs;
              const isSelected = isConnected;
              return (
                <button
                  type="button"
                  className={`w-full text-left pl-4 p-2 rounded-xs transition-colors ${
                    isSelected
                      ? 'bg-blue-50 dark:bg-blue-900/20 ring-1 ring-blue-100/10'
                      : 'bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700'
                  } ${isConnecting ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
                  key={no || `running-group-${index}`}
                  onClick={() => void onConnect(group)}
                  disabled={isConnecting}
                >
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-foreground">
                      {group.name || group.no || i18nService.t('waoUnnamedGroup')}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-green-500 dark:text-green-400">
                        {group.status?.value ?? ''}
                        {isConnecting ? ` ${i18nService.t('waoConnecting')}` : ''}
                      </span>
                      {showConnectedMark && <span className="text-xs text-blue-500 dark:text-blue-300">✓</span>}
                    </div>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center text-xs text-secondary gap-x-3 gap-y-1">
                    <span>{group.ws_server ?? ''}</span>
                    <span>{i18nService.t('waoHeartbeat')}{group.last_ping_at ?? ''}</span>
                  </div>
                </button>
              );
            })}
            {runningGroups.length === 0 && <div className="text-secondary text-center text-sm">
              <EmptyEmpty className="h-10 w-10  mx-auto mb-2" />
              {i18nService.t('waoNoRunningGroups')}
              </div>}
          </div>
        )}
        </div>
      </div>
    </div>
  );
};

export default Ws;
