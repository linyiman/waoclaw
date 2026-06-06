/**
 * LoginButton 组件 - 用户登录/登出按钮
 * 
 * 该组件负责处理用户认证状态的展示和交互：
 * - 未登录时显示登录按钮，点击后弹出登录弹窗
 * - 已登录时显示用户信息，点击后展开用户菜单
 * - 用户菜单包含：账户信息、积分余额、订阅服务、登出功能
 * 
 * @component
 * @example
 * <LoginButton />
 */

import React, { useState, useRef, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '../store';
import { authService } from '../services/auth';
import { i18nService } from '../services/i18n';
import type { CreditItem } from '../store/slices/authSlice';
import LoginAuthPopup from './LoginAuthPopup';
import UserDetailModal from './UserDetailModal';

/**
 * 根据订阅标签获取对应的徽章样式
 * 
 * @param {string} label - 订阅类型标签（如"专业版"、"进阶版"、"标准版"）
 * @returns {object|null} 徽章配置对象（包含背景色、文字色、图标），不匹配时返回 null
 */
const getSubscriptionBadge = (label: string) => {
  // Determine badge style based on label
  const isStandard = /标准|Standard/i.test(label);
  const isAdvanced = /进阶|Advanced/i.test(label);
  const isPro = /专业|Pro/i.test(label);

  if (isPro) {
    return {
      bg: 'bg-gradient-to-r from-amber-500 to-yellow-400',
      text: 'text-white',
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
          <path d="M2 4l3 12h14l3-12-5 4-5-6-5 6z" /><path d="M5 16l-1.5 4h17L19 16" />
        </svg>
      ),
    };
  }
  if (isAdvanced) {
    return {
      bg: 'bg-gradient-to-r from-purple-500 to-violet-400',
      text: 'text-white',
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </svg>
      ),
    };
  }
  if (isStandard) {
    return {
      bg: 'bg-gradient-to-r from-blue-500 to-cyan-400',
      text: 'text-white',
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
      ),
    };
  }

  return null;
};

/**
 * 格式化日期字符串
 * 
 * @param {string|null} dateStr - ISO 日期字符串（格式：YYYY-MM-DD）
 * @returns {string} 格式化后的日期（格式：YY.MM.DD），无效时返回空字符串
 */
const formatDate = (dateStr: string | null): string => {
  if (!dateStr) return '';
  // Format "2026-03-29" to "26.03.29"
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[0].slice(2)}.${parts[1]}.${parts[2]}`;
};

/**
 * 格式化积分数值
 * 
 * @param {number} n - 积分数值
 * @returns {string} 格式化后的字符串（整数直接输出，小数保留两位）
 */
const formatCredits = (n: number): string => {
  if (Number.isInteger(n)) return n.toString();
  return n.toFixed(2);
};

/**
 * 积分项行组件 - 展示单个积分项目的详细信息
 * 
 * @component
 * @param {object} props - 组件属性
 * @param {CreditItem} props.item - 积分项数据
 * @param {boolean} props.isEn - 是否为英文界面
 */
const CreditItemRow: React.FC<{ item: CreditItem; isEn: boolean }> = ({ item, isEn }) => {
  const label = isEn ? item.labelEn : item.label;
  const badge = item.type === 'subscription' ? getSubscriptionBadge(label) : null;
  const expiresText = item.expiresAt
    ? `${i18nService.t('authExpiresAt')}${formatDate(item.expiresAt)}`
    : '';

  return (
    <div className="flex flex-col gap-0.5 py-1.5 first:pt-0 last:pb-0">
      <div className="flex items-center gap-1.5">
        {badge ? (
          <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${badge.bg} ${badge.text}`}>
            {badge.icon}
            {label}
          </span>
        ) : (
          <span className="text-xs text-secondary">
            {label}
          </span>
        )}
        <span className="text-xs font-medium text-foreground">
          {formatCredits(item.creditsRemaining)}{i18nService.t('authCreditsUnit')}
        </span>
      </div>
      {expiresText && (
        <span className="text-[10px] text-secondary pl-0.5">
          {expiresText}
        </span>
      )}
    </div>
  );
};

/**
 * 用户菜单组件 - 已登录状态下显示的下拉菜单
 * 
 * 包含：账户信息、积分余额（可展开）、增值服务入口、登出按钮
 * 
 * @component
 * @param {object} props - 组件属性
 * @param {function} props.onClose - 关闭菜单的回调函数
 */
const UserMenu: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const user = useSelector((state: RootState) => state.auth.user);
  const profileSummary = useSelector((state: RootState) => state.auth.profileSummary);
  const [creditsExpanded, setCreditsExpanded] = useState(false);
  const [showUserDetail, setShowUserDetail] = useState(false);
  const isEn = i18nService.getLanguage() === 'en';

  /**
   * 组件挂载时获取用户积分信息
   */
  useEffect(() => {
    authService.fetchProfileSummary();
  }, []);

  /**
   * 处理登出操作
   */
  const handleLogout = async () => {
    await authService.logout();
    onClose();
  };

  /**
   * 处理订阅服务入口点击
   */
  const handleSubscribe = async () => {
    const { getPortalPricingUrl } = await import('../services/endpoints');
    await window.electron.shell.openExternal(getPortalPricingUrl());
  };

  /**
   * 处理"了解更多"点击
   */
  const handleLearnMore = async () => {
    const { getPortalProfileUrl } = await import('../services/endpoints');
    await window.electron.shell.openExternal(getPortalProfileUrl());
  };

  // 获取手机号后四位用于显示
  const phoneSuffix = user?.phone ? user.phone.slice(-4) : '';
  const userWithAccount = user as (typeof user & { username?: string; account?: string; email?: string }) | null;
  const loginAccount = userWithAccount?.username || userWithAccount?.account || userWithAccount?.email || user?.phone || '';

  // 计算总积分和积分项列表
  const totalCredits = profileSummary?.totalCreditsRemaining ?? 0;
  const creditItems = profileSummary?.creditItems ?? [];
  const hasCredits = creditItems.length > 0;

  return (
    <div className="absolute bottom-full left-[-0.5rem] mb-1 w-[14.5rem] bg-surface rounded-xl py-1 px-1 shadow-popover border border-border overflow-hidden z-50 popover-enter">
      {/* Account info - clickable to show detail modal */}
      <button
        type="button"
        onClick={() => setShowUserDetail(true)}
        className="w-full px-4 py-3 border-b border-border rounded-xl text-left cursor-pointer hover:bg-surface-raised transition-colors"
      >
        <div className="flex items-center gap-2">
          <img
            src={user?.avatarUrl || 'https://watestar.oss-cn-hangzhou.aliyuncs.com/w/default_avatar.png'}
            alt=""
            className="h-8 w-8 rounded-full object-cover shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground truncate">
              {user?.nickname || phoneSuffix}
            </div>
            {loginAccount && (
              <div className="text-xs text-secondary mt-0.5 truncate">
                {loginAccount}
              </div>
            )}
          </div>
        </div>
      </button>

      {/* Credits section - collapsible */}
      <div className="border-b  border-border">
        <button
          type="button"
          onClick={() => setCreditsExpanded(!creditsExpanded)}
          className="w-full rounded-xl px-4 py-2.5 flex items-center justify-between cursor-pointer hover:bg-surface-raised transition-colors"
        >
          <span className="text-xs text-secondary">
            {i18nService.t('authCreditsRemaining')}
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-foreground">
              {formatCredits(totalCredits)}{i18nService.t('authCreditsUnit')}
            </span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`text-secondary transition-transform duration-200 ${creditsExpanded ? 'rotate-180' : ''}`}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </div>
        </button>

        {/* Expanded credit details */}
        {creditsExpanded && (
          <div className="px-4 pb-3">
            {hasCredits ? (
              <div className="divide-y divide-border">
                {creditItems.map((item, idx) => (
                  <CreditItemRow key={idx} item={item} isEn={isEn} />
                ))}
              </div>
            ) : (
              <div className="text-xs text-secondary py-1">
                {i18nService.t('authZeroCredits')}
              </div>
            )}
            <button
              type="button"
              onClick={handleLearnMore}
              className="mt-2 text-xs rounded-xl text-primary hover:underline cursor-pointer"
            >
              {i18nService.t('authLearnMore')}
            </button>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="py-1">
        <button
          type="button"
          onClick={handleSubscribe}
          className="w-full px-4 py-2 text-left rounded-xl text-sm text-foreground hover:bg-surface-raised transition-colors cursor-pointer"
        >
          {i18nService.t('authValueAddedServices')}
        </button>
        <button
          type="button"
          onClick={handleLogout}
          className="w-full rounded-xl px-4 py-2 text-left text-sm text-red-500 hover:bg-surface-raised transition-colors cursor-pointer flex items-center gap-2"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
          {i18nService.t('authLogout')}
        </button>
      </div>
      
      {/* User detail modal */}
      <UserDetailModal
        show={showUserDetail}
        onClose={() => setShowUserDetail(false)}
        user={user || {}}
      />
    </div>
  );
};

/**
 * LoginButton 主组件
 * 
 * 根据用户登录状态显示不同内容：
 * - 未登录：显示登录按钮，点击弹出登录弹窗
 * - 已登录：显示用户头像和昵称，点击展开用户菜单
 * 
 * @component
 */
const LoginButton: React.FC = () => {
  // 从 Redux store 获取认证状态
  const { isLoggedIn, isLoading, user } = useSelector((state: RootState) => state.auth);
  
  // 控制菜单和登录弹窗的显示状态
  const [showMenu, setShowMenu] = useState(false);
  const [showLoginPopup, setShowLoginPopup] = useState<boolean>(false);
  
  // 用于检测点击外部区域关闭菜单
  const containerRef = useRef<HTMLDivElement>(null);

  /**
   * 监听点击外部区域关闭菜单
   */
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowMenu(false);
      }
    };
    if (showMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showMenu]);

  // 加载状态时不显示任何内容
  if (isLoading) {
    return null;
  }

  /**
   * 处理按钮点击事件
   * - 已登录：切换菜单显示状态
   * - 未登录：打开登录弹窗
   */
  const handleClick = async () => {
    if (isLoggedIn) {
      setShowMenu(!showMenu);
    } else {
      console.log('登录')
      setShowLoginPopup(true);
      // await authService.login();
    }
  };

  // 获取手机号后四位用于显示
  const phoneSuffix = user?.phone ? user.phone.slice(-4) : '';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-sm font-medium text-secondary hover:text-foreground hover:bg-surface-raised transition-colors cursor-pointer"
      >
        {isLoggedIn ? (
          <>
            {user?.avatarUrl ? (
              <img src={user.avatarUrl} alt="" className="h-4 w-4 rounded-full" />
            ) : (
              <img src="https://watestar.oss-cn-hangzhou.aliyuncs.com/w/default_avatar.png" alt="" className="h-4 w-4 rounded-full" />
            )}
            <span className="truncate max-w-[80px]">{user?.nickname || `****${phoneSuffix}`}</span>
          </>
        ) : (
          <>
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4"><circle cx="12" cy="8" r="5" /><path d="M20 21a8 8 0 0 0-16 0" /></svg>
            {i18nService.t('login')}
          </>
        )}
      </button>
      {showMenu && <UserMenu onClose={() => setShowMenu(false)} />}
      <LoginAuthPopup show={showLoginPopup} onClose={() => setShowLoginPopup(false)} />
    </div>
  );
};

export default LoginButton;
