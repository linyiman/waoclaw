import { contextBridge, ipcRenderer } from 'electron';

export interface TunnelNodeInfo {
  client_id: string;
  url: string;
  path?: string;
  model?: string;
  api_key?: string;
}

export interface WattClawAPI {
  getVersion: () => Promise<string>;
  getBrandIconDataUrl: () => Promise<string>;
  getGatewayStatus: () => Promise<'running' | 'stopped'>;
  getGatewayUrl: () => Promise<string>;
  getGatewayChatUrl: () => Promise<string>;
  openGatewayUi: () => Promise<{ success: boolean; error?: string }>;
  startGateway: (userToken?: string | null) => Promise<{ success: boolean; error?: string }>;
  openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
  restartGateway: () => Promise<{ success: boolean; error?: string }>;
  stopGateway: () => Promise<{ success: boolean; error?: string }>;
  setGatewayModelBaseUrl: (no: string) => Promise<{ success: boolean; error?: string }>;
  setGatewayTunnelNode: (node: TunnelNodeInfo | null) => Promise<{ success: boolean; error?: string }>;
  clearOpenClawChatContext: (sessionKey?: string) => Promise<{ success: boolean; error?: string }>;
  quit: () => Promise<void>;
  showWindow: () => Promise<void>;
  onGatewayReady: (callback: () => void) => () => void;
  onGatewayError: (callback: (error: string) => void) => () => void;
  onGatewayOutput: (callback: (output: string) => void) => () => void;
  onRestartGateway: (callback: () => void) => () => void;

  // WS
  wsConnect: (url: string, accessKey: string, status: string) => Promise<boolean>;
  wsDisconnect: () => Promise<boolean>;
  wsSend: (data: any) => Promise<boolean>;
  onWsEvent: (callback: (event: any) => void) => () => void;

  ocConnect: () => Promise<boolean>;
  ocGetStatus: () => Promise<'disconnected' | 'connecting' | 'connected'>;
  ocDisconnect: () => Promise<boolean>;
  ocChatSend: (message: string, sessionKey?: string) => Promise<{ ok: boolean; payload?: any; error?: string }>;
  onOcEvent: (callback: (event: any) => void) => () => void;
}

const api: WattClawAPI = {
  getVersion: () => ipcRenderer.invoke('app:version'),
  getBrandIconDataUrl: () => ipcRenderer.invoke('app:brandIcon'),
  getGatewayStatus: () => ipcRenderer.invoke('gateway:status'),
  getGatewayUrl: () => ipcRenderer.invoke('gateway:url'),
  getGatewayChatUrl: () => ipcRenderer.invoke('gateway:chatUrl'),
  openGatewayUi: () => ipcRenderer.invoke('gateway:openUi'),
  startGateway: (userToken) => ipcRenderer.invoke('gateway:start', { userToken }),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  restartGateway: () => ipcRenderer.invoke('gateway:restart'),
  stopGateway: () => ipcRenderer.invoke('gateway:stop'),
  setGatewayModelBaseUrl: (no) => ipcRenderer.invoke('gateway:setModelBaseUrl', { no }),
  setGatewayTunnelNode: (node) => ipcRenderer.invoke('gateway:setTunnelNode', { node }),
  clearOpenClawChatContext: (sessionKey) => ipcRenderer.invoke('oc:clearChatContext', { sessionKey }),
  quit: () => ipcRenderer.invoke('app:quit'),
  showWindow: () => ipcRenderer.invoke('app:show'),

  onGatewayReady: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('gateway:ready', handler);
    return () => ipcRenderer.removeListener('gateway:ready', handler);
  },

  onGatewayError: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, error: string) => callback(error);
    ipcRenderer.on('gateway:error', handler);
    return () => ipcRenderer.removeListener('gateway:error', handler);
  },

  onGatewayOutput: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, output: string) => callback(output);
    ipcRenderer.on('gateway:output', handler);
    return () => ipcRenderer.removeListener('gateway:output', handler);
  },

  onRestartGateway: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('tray:restart-gateway', handler);
    return () => ipcRenderer.removeListener('tray:restart-gateway', handler);
  },

  wsConnect: (url, accessKey, status) => ipcRenderer.invoke('ws:connect', { url, accessKey, status }),
  wsDisconnect: () => ipcRenderer.invoke('ws:disconnect'),
  wsSend: (data) => ipcRenderer.invoke('ws:send', data),
  onWsEvent: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('ws:event', handler);
    return () => ipcRenderer.removeListener('ws:event', handler);
  },

  ocConnect: () => ipcRenderer.invoke('ocws:connect'),
  ocGetStatus: () => ipcRenderer.invoke('ocws:status'),
  ocDisconnect: () => ipcRenderer.invoke('ocws:disconnect'),
  ocChatSend: (message, sessionKey) => ipcRenderer.invoke('ocws:chatSend', { message, sessionKey }),
  onOcEvent: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('ocws:event', handler);
    return () => ipcRenderer.removeListener('ocws:event', handler);
  },
};

const loc = (globalThis as any).location;
const isDevServer = loc?.hostname === 'localhost' && loc?.port === '5173';
const isAppFile = loc?.protocol === 'file:';

if (isDevServer || isAppFile) {
  console.log('Exposing waoclaw API');
  contextBridge.exposeInMainWorld('wattclaw', api);
  contextBridge.exposeInMainWorld('waoclaw', api);
} else {
  console.error('Not exposing waoclaw API, loc:', loc);
}
