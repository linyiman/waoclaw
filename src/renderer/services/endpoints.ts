/**
 * 集中管理所有业务 API 端点。
 * 后续新增的业务接口也应在此文件中配置。
 */

import { configService } from './config';

const isTestMode = () => {
  return configService.getConfig().app?.testMode === true;
};

// 自动更新
export const getUpdateCheckUrl = () => isTestMode()
  ? 'https://wao.wiki/config/update'
  : 'https://wao.wiki/config/update';

// 手动检查更新
export const getManualUpdateCheckUrl = () => isTestMode()
  ? 'https://wao.wiki/config/update'
  : 'https://wao.wiki/config/update';

export const getFallbackDownloadUrl = () => isTestMode()
  ? 'https://www.aiu.wiki/#/download-list'
  : 'https://www.aiu.wiki/#/download-list';

// Skill 商店
export const getSkillStoreUrl = () => isTestMode()
  ? 'https://wao.wiki/skill-store'
  : 'https://wao.wiki/skill-store';

// 登录地址
export const getLoginOvermindUrl = () => isTestMode()
  ? 'https://www.aiu.wiki/#/login'
  : 'https://www.aiu.wiki/#/login';

// Portal 页面
const PORTAL_BASE_TEST = 'https://wao.wiki/portal';
const PORTAL_BASE_PROD = 'https://wao.wiki/portal';

const getPortalBase = () => isTestMode() ? PORTAL_BASE_TEST : PORTAL_BASE_PROD;

export const getPortalPricingUrl = () => `${getPortalBase()}/pricing`;
export const getPortalProfileUrl = () => `${getPortalBase()}/profile`;
