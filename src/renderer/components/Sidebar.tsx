import React, { useEffect, useState, useCallback } from 'react';
import GroupAgent from './icons/GroupAgent';
import Modal from './common/Modal';
import { useSelector } from 'react-redux';
import {
  selectCoworkSessions,
  selectCurrentSessionId,
} from '../store/selectors/coworkSelectors';
import { RootState } from '../store';
import { agentService } from '../services/agent';
import { coworkService } from '../services/cowork';
import { i18nService } from '../services/i18n';
import { configService } from '../services/config';
import { defaultConfig } from '../config';

import CoworkSessionList from './cowork/CoworkSessionList';
import CoworkSearchModal from './cowork/CoworkSearchModal';
import LoginButton from './LoginButton';
import ComposeIcon from './icons/ComposeIcon';
import ConnectorIcon from './icons/ConnectorIcon';
import SearchIcon from './icons/SearchIcon';
import ClockIcon from './icons/ClockIcon';
import PuzzleIcon from './icons/PuzzleIcon';
import SidebarToggleIcon from './icons/SidebarToggleIcon';
import TrashIcon from './icons/TrashIcon';
import SettingsIcon from './icons/Settings';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import Protocol from './setting/Protocol';


interface SidebarProps {
  onShowSettings: () => void;
  onShowLogin?: () => void;
  activeView: 'cowork' | 'skills' | 'scheduledTasks' | 'mcp' | 'agents';
  onShowSkills: () => void;
  onShowCowork: () => void;
  onShowScheduledTasks: () => void;
  onShowMcp: () => void;
  onShowAgents: () => void;
  onNewChat: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  updateBadge?: React.ReactNode;
  hideLogin?: boolean;
}

const Sidebar: React.FC<SidebarProps> = ({
  onShowSettings,
  activeView,
  onShowSkills,
  onShowCowork,
  onShowScheduledTasks,
  onShowMcp,
  onShowAgents,
  onNewChat,
  isCollapsed,
  onToggleCollapse,
  updateBadge,
  hideLogin,
}) => {
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const scheduledTaskCount = useSelector((state: RootState) => state.scheduledTask.tasks.length);
  const sessions = useSelector(selectCoworkSessions);
  const filteredSessions = sessions.filter((s) => !s.agentId || s.agentId === currentAgentId);
  const currentSessionId = useSelector(selectCurrentSessionId);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isBatchMode, setIsBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [newChatShortcut, setNewChatShortcut] = useState('');
  const isMac = window.electron.platform === 'darwin';

  const loadShortcuts = useCallback(() => {
    const { shortcuts } = configService.getConfig();
    const currentShortcuts = {
      ...defaultConfig.shortcuts,
      ...(shortcuts ?? {}),
    };
    setNewChatShortcut(currentShortcuts.newChat ?? '');
  }, []);

  useEffect(() => {
    loadShortcuts();
  }, [loadShortcuts]);

  useEffect(() => {
    const handleConfigUpdated = () => {
      loadShortcuts();
    };
    window.addEventListener('config-updated', handleConfigUpdated);
    return () => {
      window.removeEventListener('config-updated', handleConfigUpdated);
    };
  }, [loadShortcuts]);

  useEffect(() => {
    const handleSearch = () => {
      onShowCowork();
      setIsSearchOpen(true);
    };
    window.addEventListener('cowork:shortcut:search', handleSearch);
    return () => {
      window.removeEventListener('cowork:shortcut:search', handleSearch);
    };
  }, [onShowCowork]);

  useEffect(() => {
    if (!isCollapsed) return;
    setIsSearchOpen(false);
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, [isCollapsed]);

  const handleSelectSession = async (sessionId: string) => {
    onShowCowork();
    await coworkService.loadSession(sessionId);
  };

  const handleDeleteSession = async (sessionId: string) => {
    await coworkService.deleteSession(sessionId);
  };

  const handleTogglePin = async (sessionId: string, pinned: boolean) => {
    await coworkService.setSessionPinned(sessionId, pinned);
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    await coworkService.renameSession(sessionId, title);
  };

  const handleEnterBatchMode = useCallback((sessionId: string) => {
    setIsBatchMode(true);
    setSelectedIds(new Set([sessionId]));
  }, []);

  const handleExitBatchMode = useCallback(() => {
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, []);

  const handleToggleSelection = useCallback((sessionId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(prev => {
      if (prev.size === filteredSessions.length) {
        return new Set();
      }
      return new Set(filteredSessions.map(s => s.id));
    });
  }, [filteredSessions]);

  const handleBatchDeleteClick = useCallback(() => {
    if (selectedIds.size === 0) return;
    setShowBatchDeleteConfirm(true);
  }, [selectedIds.size]);

  const handleBatchDelete = useCallback(async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    await coworkService.deleteSessions(ids);
    handleExitBatchMode();
  }, [selectedIds, handleExitBatchMode]);

  // ipcRenderer.on('login', () => {
  //   console.log('显示登录弹窗')
  // })

  return (
    <aside
      className={`shrink-0 bg-surface-raised flex flex-col sidebar-transition overflow-hidden ${
        isCollapsed ? 'w-0' : 'w-60'
      }`}
    >
      <div className="pt-3">
        <div className="draggable sidebar-header-drag h-8 flex items-center justify-between px-3">
          <div className={`${isMac ? 'pl-[68px]' : ''}`}>
           <div className="flex items-center">
            <img src="logo.png" alt="logo" className="h-6 mx-auto rounded-xs" />
            <p className="text-sm font-medium text-foreground pl-2">WaoClaw</p>
           </div>
          </div>
          <div>{updateBadge}</div>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="non-draggable h-8 w-8 inline-flex items-center justify-center rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            aria-label={isCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
          >
            <SidebarToggleIcon className="h-4 w-4" isCollapsed={isCollapsed} />
          </button>
        </div>
        <div className="mt-3 space-y-1 px-2">
          <div className="gap-2 flex justify-between">
            <button
              type="button"
              onClick={() => {
                onShowCowork();
                setIsSearchOpen(true);
              }}
              className="group w-3/5 mx-auto block bg-white space-y-3 rounded-lg p-1.5 mb-2 ring-1 ring-gray-900/5 hover:bg-gray-900/5 hover:ring-sky-100/5 dark:bg-white/5 dark:ring-white/10">
                <div className="flex items-center justify-between text-[#999] hover:text-[#333] dark:text-[#666] dark:hover:text-[#999]">
                  <div className="flex items-center space-x-3">
                    <SearchIcon className="h-4 w-4" />
                    <div className="text-sm">{i18nService.t('search')}</div>
                  </div>
                </div>
            </button>
            <Protocol />
          </div>
          <button
            type="button"
            onClick={onNewChat}
            className={`w-full bg-primary-muted text-primary inline-flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeView === 'cowork'
                ? 'bg-primary/10 text-primary hover:bg-primary/20 font-semibold'
                : 'text-secondary text-primary hover:text-foreground'
            }`}
          >
            <ComposeIcon className="h-4 w-4" />
            
            {i18nService.t('newChat')}
            <span className="ml-auto text-xs opacity-20">
              {newChatShortcut}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowScheduledTasks();
            }}
            className={`w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-sm font-medium transition-colors ${
              activeView === 'scheduledTasks'
                ? 'bg-primary/10 text-primary hover:bg-primary/20 font-semibold hover:bg-black/[0.06]'
                : 'hover:bg-black/[0.06]'
            }`}
          >
            <ClockIcon className="h-4 w-4" />
            {i18nService.t('scheduledTasks')}
            {scheduledTaskCount > 0 && (
              <span className="ml-auto">
                <span className="px-1.5 text-xs bg-primary text-white rounded-full">
                  {scheduledTaskCount > 99 ? '99+' : scheduledTaskCount}
                </span>
              </span>
            )}
          </button>
          {scheduledTaskCount==99999999 && (
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowSkills();
            }}
            className={`w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-sm font-medium transition-colors ${
              activeView === 'skills'
                ? 'bg-primary/10 text-primary hover:bg-primary/20 font-semibold'
                : 'hover:text-foreground hover:bg-surface-raised'
            }`}
          >
            <PuzzleIcon className="h-4 w-4" />
            {i18nService.t('skills')}
          </button>
          )}
          {scheduledTaskCount==99999999 && (
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowMcp();
            }}
            className={`w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-sm font-medium transition-colors ${
              activeView === 'mcp'
                ? 'bg-primary/10 text-primary hover:bg-primary/20 font-semibold'
                : 'hover:text-foreground hover:bg-surface-raised'
            }`}
          >
            <ConnectorIcon className="h-4 w-4" />
            {i18nService.t('mcpServers')}
          </button>
          )}
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              onShowAgents();
            }}
            className={`w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeView === 'agents'
                ? 'bg-primary/10 text-primary hover:bg-primary/20 font-semibold'
                : 'hover:text-foreground hover:bg-surface-raised'
            }`}
          >
            <GroupAgent className="h-4 w-4" />
            {i18nService.t('myAgents')}
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-2.5 pb-4">
        <SidebarAgentList
          onShowCowork={onShowCowork}
          onSessionsLoadingChange={setSessionsLoading}
        />
        <div className="pt-3 pb-2 text-sm font-medium text-secondary opacity-50 border-t pt-4 border-border shrink-2">
          {i18nService.t('coworkHistory')}
        </div>
        <CoworkSessionList
          sessions={filteredSessions}
          isLoading={sessionsLoading}
          currentSessionId={currentSessionId}
          isBatchMode={isBatchMode}
          selectedIds={selectedIds}
          onSelectSession={handleSelectSession}
          onDeleteSession={handleDeleteSession}
          onTogglePin={handleTogglePin}
          onRenameSession={handleRenameSession}
          onToggleSelection={handleToggleSelection}
          onEnterBatchMode={handleEnterBatchMode}
        />
      </div>
      <CoworkSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        sessions={filteredSessions}
        currentSessionId={currentSessionId}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
        onTogglePin={handleTogglePin}
        onRenameSession={handleRenameSession}
      />
      {isBatchMode ? (
        <div className="px-3 pb-3 pt-1 flex items-center justify-between">
          <label className="flex items-center gap-2 cursor-pointer text-sm text-secondary">
            <input
              type="checkbox"
              checked={selectedIds.size === filteredSessions.length && filteredSessions.length > 0}
              onChange={handleSelectAll}
              className="h-4 w-4 rounded border-gray-300 dark:border-gray-600 accent-primary cursor-pointer"
            />
            {i18nService.t('batchSelectAll')}
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleBatchDeleteClick}
              disabled={selectedIds.size === 0}
              className={`inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                selectedIds.size > 0
                  ? 'bg-red-500 hover:bg-red-600 text-white'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed'
              }`}
            >
              <TrashIcon className="h-3.5 w-3.5" />
              {selectedIds.size > 0 ? `${selectedIds.size}` : ''}
            </button>
            <button
              type="button"
              onClick={handleExitBatchMode}
              className="px-3 py-1.5 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              {i18nService.t('batchCancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="px-3 pb-3 pt-1 border-t border-border flex items-center gap-1">
          {!hideLogin && (
            <>
              <LoginButton />
              <div className="flex-1" />
            </>
          )}
          <button
            type="button"
            onClick={() => onShowSettings()}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-sm font-medium text-secondary hover:text-foreground hover:bg-surface-raised transition-colors"
            aria-label={i18nService.t('settings')}
          >
            <SettingsIcon className="h-4 w-4" />
            {i18nService.t('settings')}
          </button>
        </div>
      )}
      {/* Batch Delete Confirmation Modal */}
      {showBatchDeleteConfirm && (
        <Modal onClose={() => setShowBatchDeleteConfirm(false)} className="w-full max-w-sm mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center gap-3 px-5 py-4">
              <div className="p-2 rounded-full bg-red-100 dark:bg-red-900/30">
                <ExclamationTriangleIcon className="h-5 w-5 text-red-600 dark:text-red-500" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {i18nService.t('batchDeleteConfirmTitle')}
              </h2>
            </div>
            <div className="px-5 pb-4">
              <p className="text-sm text-secondary">
                {i18nService.t('batchDeleteConfirmMessage').replace('{count}', String(selectedIds.size))}
              </p>
            </div>
            <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
              <button
                onClick={() => setShowBatchDeleteConfirm(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                onClick={handleBatchDelete}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-red-500 hover:bg-red-600 text-white transition-colors"
              >
                {i18nService.t('batchDelete')} ({selectedIds.size})
              </button>
            </div>
        </Modal>
      )}
    </aside>
  );
};

/* ── Simplified agent list for sidebar quick-switch ─── */

const SidebarAgentList: React.FC<{
  onShowCowork: () => void;
  onSessionsLoadingChange: (loading: boolean) => void;
}> = ({ onShowCowork, onSessionsLoadingChange }) => {
  const agents = useSelector((state: RootState) => state.agent.agents);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);

  useEffect(() => {
    agentService.loadAgents();
  }, []);

  const enabledAgents = agents.filter((a) => a.enabled);

  const handleSwitch = async (agentId: string) => {
    if (agentId === currentAgentId) return;
    agentService.switchAgent(agentId);
    onShowCowork();
    onSessionsLoadingChange(true);
    try {
      await coworkService.loadSessions(agentId);
    } finally {
      onSessionsLoadingChange(false);
    }
  };

  return (
    <div className="px-5 pb-2">
      <div className="space-y-0.5">
        {enabledAgents.map((agent) => (
          <div
            key={agent.id}
            className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm cursor-pointer transition-colors ${
              currentAgentId === agent.id
                ? 'bg-primary/10 text-primary'
                : 'text-secondary hover:bg-surface-raised'
            }`}
            onClick={() => handleSwitch(agent.id)}
          >
            <span className="text-base leading-none">{agent.icon || (agent.id === 'main' ? '💻' : '🤖')}</span>
            <span className="truncate flex-1 text-xs font-medium">{agent.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export default Sidebar;
