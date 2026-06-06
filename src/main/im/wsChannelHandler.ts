/**
 * Custom WebSocket Channel for OpenClaw
 * 
 * 实现自定义机器人通道，通过 WebSocket 与服务器通信
 * 消息流程：
 * 1. 服务器 → WebSocket → 应用 → OpenClaw 处理
 * 2. OpenClaw 回复 → 应用 → WebSocket → 服务器
 * 
 * 支持的消息类型：
 * - im_message: 用户消息（接收）
 * - im_message_update: 流式消息更新（发送）
 * - im_complete: 任务完成（发送）
 * - im_error: 错误消息（发送）
 * - im_permission_request: 权限请求（发送/接收）
 * - im_scheduled_task: 定时任务（发送）
 * - im_session_stopped: 会话停止（发送）
 */

import { EventEmitter } from 'events';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { CoworkRuntime, PermissionRequest } from '../libs/agentEngine/types';
import type { CoworkStore, CoworkMessage } from '../coworkStore';
import type { IMStore } from './imStore';
import type { IMMessage, Platform, IMSessionMapping } from './types';
import { analyzeIMReply, DEFAULT_IM_EMPTY_REPLY } from './imReplyGuard';
import {
  type IMScheduledTaskCreationResult,
  type IMScheduledTaskRequestDetector,
  type ParsedIMScheduledTaskRequest,
} from './imScheduledTaskHandler';
import { t } from '../i18n';

// ==================== WebSocket Channel 消息类型 ====================

export interface WsChannelMessageBase {
  request_id: string;
  cmd: string;
  params?: Record<string, unknown>;
}

export interface WsChannelMessageItem {
  sessionId?: string;      // 会话ID
  role: string;            // 角色，如 'user'
  message: string;         // 消息内容
}

export interface WsChannelUserMessage extends WsChannelMessageBase {
  cmd: 'im_message';
  params: {
    messages: WsChannelMessageItem[];
  };
}

export interface WsChannelGetChatList extends WsChannelMessageBase {
  cmd: 'get_im_chat_lists';
  params?: Record<string, unknown>;
}

export interface WsChannelMessageUpdate extends WsChannelMessageBase {
  cmd: 'im_message_update';
  params: {
    sessionId: string;
    content: string;
    isFinal?: boolean;
  };
}

export interface WsChannelComplete extends WsChannelMessageBase {
  cmd: 'im_complete';
  params: {
    sessionId: string;
    reply: string;
    messageCount: number;
  };
}

export interface WsChannelError extends WsChannelMessageBase {
  cmd: 'im_error';
  params: {
    sessionId: string;
    error: string;
  };
}

export interface WsChannelPermissionRequest extends WsChannelMessageBase {
  cmd: 'im_permission_request';
  params: {
    sessionId: string;
    requestId: string;
    toolName: string;
    description: string;
    timeoutMs: number;
  };
}

export interface WsChannelPermissionResponse extends WsChannelMessageBase {
  cmd: 'im_permission_response';
  params: {
    sessionId: string;
    requestId: string;
    approved: boolean;
    message?: string;
  };
}

export interface WsChannelScheduledTask extends WsChannelMessageBase {
  cmd: 'im_scheduled_task';
  params: {
    jobId: string;
    content: string;
    scheduledAt: number;
    jobName?: string;
  };
}

export interface WsChannelSessionStopped extends WsChannelMessageBase {
  cmd: 'im_session_stopped';
  params: {
    sessionId: string;
    partialReply?: string;
  };
}

export interface WsChannelClawNotification extends WsChannelMessageBase {
  cmd: 'claw_notification';
  params: {
    sessionid: string;
    reply: string;
  };
}

export interface WsChannelChatList extends WsChannelMessageBase {
  cmd: 'im_chat_list';
  params: {
    chats: Array<{
      sessionId: string;
      title: string;
      updatedAt: number;
    }>;
  };
}

export interface WsChannelChatEdit extends WsChannelMessageBase {
  cmd: 'im_chat_edit';
  params: {
    sessionId: string;
    title?: string;
  };
}

export interface WsChannelChatDelete extends WsChannelMessageBase {
  cmd: 'im_chat_delete';
  params: {
    sessionId: string;
  };
}

export interface WsChannelChatEditResult extends WsChannelMessageBase {
  cmd: 'im_chat_edit_result';
  params: {
    sessionId: string;
    success: boolean;
    message: string;
  };
}

export interface WsChannelChatDeleteResult extends WsChannelMessageBase {
  cmd: 'im_chat_delete_result';
  params: {
    sessionId: string;
    success: boolean;
    message: string;
  };
}

export interface WsChannelGetItemContent extends WsChannelMessageBase {
  cmd: 'get_im_item_content';
  params: {
    sessionId: string;
  };
}

export interface WsChannelItemContent extends WsChannelMessageBase {
  cmd: 'get_im_item_content_result';
  params: {
    sessionId: string;
    messages: Array<{
      messageId: string;
      role: string;
      content: string;
      timestamp?: number;
    }>;
  };
}

export interface WsChannelCheckClientOnlineResult extends WsChannelMessageBase {
  cmd: 'check_client_online_result';
  params: {
    access_key: string;
    online: boolean;
    type: string;
  };
  status?: number;
}

export interface WsChannelScheduledList extends WsChannelMessageBase {
  cmd: 'im_scheduled_list';
  params?: Record<string, unknown>;
}

export interface WsChannelScheduledDelete extends WsChannelMessageBase {
  cmd: 'im_scheduled_delete';
  params: {
    taskId: string;
  };
}

export interface WsChannelScheduledResult extends WsChannelMessageBase {
  cmd: 'im_scheduled_result';
  params: {
    success: boolean;
    tasks?: Array<{
      id: string;
      name: string;
      enabled: boolean;
      scheduleAt?: string;
      schedule?: string;
      createdAt?: string;
    }>;
    message?: string;
  };
}

export interface WsChannelScheduledDeleteResult extends WsChannelMessageBase {
  cmd: 'im_scheduled_delete_result';
  params: {
    success: boolean;
    taskId: string;
    message: string;
  };
}

export type WsChannelOutboundMessage =
  | WsChannelMessageUpdate
  | WsChannelComplete
  | WsChannelError
  | WsChannelPermissionRequest
  | WsChannelScheduledTask
  | WsChannelClawNotification
  | WsChannelSessionStopped
  | WsChannelChatList
  | WsChannelChatEditResult
  | WsChannelChatDeleteResult
  | WsChannelItemContent
  | WsChannelCheckClientOnlineResult
  | WsChannelScheduledResult
  | WsChannelScheduledDeleteResult;

export type WsChannelInboundMessage =
  | WsChannelUserMessage
  | WsChannelPermissionResponse
  | WsChannelGetChatList
  | WsChannelChatEdit
  | WsChannelChatDelete
  | WsChannelScheduledList
  | WsChannelScheduledDelete;

// ==================== 消息累积器 ====================

interface MessageAccumulator {
  requestId: string;
  messages: CoworkMessage[];
  resolve?: (text: string) => void;
  reject?: (error: Error) => void;
  timeoutId?: NodeJS.Timeout;
}

// ==================== 配置 ====================

export interface WsChannelOptions {
  coworkRuntime: CoworkRuntime;
  coworkStore: CoworkStore;
  imStore: IMStore;
  getSkillsPrompt?: () => Promise<string | null>;
  detectScheduledTaskRequest?: IMScheduledTaskRequestDetector;
  createScheduledTask?: (params: {
    sessionId: string;
    message: IMMessage;
    request: ParsedIMScheduledTaskRequest;
  }) => Promise<IMScheduledTaskCreationResult>;
  sendToWs: (message: WsChannelOutboundMessage) => boolean;
}

const PERMISSION_CONFIRM_TIMEOUT_MS = 60_000; // 60 秒
const ACCUMULATOR_TIMEOUT_MS = 5 * 60 * 1000; // 5 分钟
const IM_ALLOW_RESPONSE_RE = /^(允许|同意|yes|y)$/i;
const IM_DENY_RESPONSE_RE = /^(拒绝|不同意|no|n)$/i;

// ==================== 自定义 WebSocket Channel ====================

export class WsChannelHandler extends EventEmitter {
  private coworkRuntime: CoworkRuntime;
  private coworkStore: CoworkStore;
  private imStore: IMStore;
  private getSkillsPrompt?: () => Promise<string | null>;
  private detectScheduledTaskRequest?: IMScheduledTaskRequestDetector;
  private createScheduledTask?: (params: {
    sessionId: string;
    message: IMMessage;
    request: ParsedIMScheduledTaskRequest;
  }) => Promise<IMScheduledTaskCreationResult>;
  sendToWs: (message: WsChannelOutboundMessage) => boolean;

  // 会话追踪
  private messageAccumulators: Map<string, MessageAccumulator> = new Map();
  private imSessionIds: Set<string> = new Set();
  private pendingPermissions: Map<string, { requestId: string; sessionId: string; request: PermissionRequest; timeoutId?: NodeJS.Timeout }> = new Map();

  // 事件处理器
  private readonly onMessage = this.handleMessage.bind(this);
  private readonly onMessageUpdate = this.handleMessageUpdate.bind(this);
  private onPermissionRequest = this.handlePermissionRequest.bind(this);
  private readonly onComplete = this.handleComplete.bind(this);
  private readonly onError = this.handleError.bind(this);
  private readonly onSessionStopped = this.handleSessionStopped.bind(this);

  constructor(options: WsChannelOptions) {
    super();
    this.coworkRuntime = options.coworkRuntime;
    this.coworkStore = options.coworkStore;
    this.imStore = options.imStore;
    this.getSkillsPrompt = options.getSkillsPrompt;
    this.detectScheduledTaskRequest = options.detectScheduledTaskRequest;
    this.createScheduledTask = options.createScheduledTask;
    this.sendToWs = options.sendToWs;

    this.initializeMappedSessions();
    this.setupEventListeners();
  }

  // ==================== 初始化 ====================

  private initializeMappedSessions(): void {
    for (const mapping of this.imStore.listSessionMappings()) {
      const session = this.coworkStore.getSession(mapping.coworkSessionId);
      if (!session) continue;
      this.trackSessionMapping(mapping);
    }
  }

  private trackSessionMapping(mapping: IMSessionMapping): void {
    this.imSessionIds.add(mapping.coworkSessionId);
  }

  private ensureTrackedSession(sessionId: string): boolean {
    console.log(`[WsChannelHandler] ensureTrackedSession: sessionId=${sessionId}, imSessionIds.has=${this.imSessionIds.has(sessionId)}`);
    if (this.imSessionIds.has(sessionId)) {
      console.log(`[WsChannelHandler] Session found in imSessionIds`);
      return true;
    }
    const mapping = this.imStore.getSessionMappingByCoworkSessionId(sessionId);
    console.log(`[WsChannelHandler] Mapping found: ${!!mapping}`);
    if (!mapping) {
      console.log(`[WsChannelHandler] No mapping found, returning false`);
      return false;
    }
    this.trackSessionMapping(mapping);
    return true;
  }

  private setupEventListeners(): void {
    this.coworkRuntime.on('message', this.onMessage);
    this.coworkRuntime.on('messageUpdate', this.onMessageUpdate);
    this.coworkRuntime.on('permissionRequest', this.onPermissionRequest);
    this.coworkRuntime.on('complete', this.onComplete);
    this.coworkRuntime.on('error', this.onError);
    this.coworkRuntime.on('sessionStopped', this.onSessionStopped);
  }

  // ==================== 消息处理 ====================

  /**
   * 处理来自 WebSocket 的用户消息
   */
  async processMessage(message: WsChannelUserMessage): Promise<string> {
    try {
      return await this.processMessageInternal(message);
    } catch (error) {
      if (!this.isSessionNotFoundError(error)) {
        throw error;
      }
      console.warn(`[WsChannelHandler] Cowork session mapping is stale, recreating session`);
      return this.processMessageInternal(message, true);
    }
  }

  private async processMessageInternal(message: WsChannelUserMessage, forceNewSession = false): Promise<string> {
    const messageItem = message.params.messages?.[0];
    if (!messageItem) {
      throw new Error('消息内容为空');
    }

    const { sessionId: providedSessionId } = messageItem;
    
    let coworkSessionId: string;
    
    if (!providedSessionId) {
      console.log(`[WsChannelHandler] 未提供 sessionId，创建新会话`);
      coworkSessionId = await this.createNewCoworkSession(messageItem.message);
    } else {
      const allSessions = this.coworkStore.listSessions();
      const sessionIds = allSessions.map(s => s.id);
      console.log(`[WsChannelHandler] 当前会话列表: ${JSON.stringify(sessionIds)}`);
      console.log(`[WsChannelHandler] 尝试查找会话: ${providedSessionId}`);
      
      const existingSession = this.coworkStore.getSession(providedSessionId);
      if (existingSession && !forceNewSession) {
        console.log(`[WsChannelHandler] 找到现有会话: ${providedSessionId}`);
        coworkSessionId = providedSessionId;
        // 确保现有会话也被追踪
        if (!this.imSessionIds.has(coworkSessionId)) {
          console.log(`[WsChannelHandler] Adding existing session to tracking: ${coworkSessionId}`);
          this.imSessionIds.add(coworkSessionId);
        }
      } else {
        console.log(`[WsChannelHandler] 会话不存在(${providedSessionId})，使用用户提供的sessionId创建新会话`);
        coworkSessionId = await this.createNewCoworkSession(messageItem.message, providedSessionId);
        // 将新创建的会话添加到追踪列表中
        console.log(`[WsChannelHandler] Adding session to tracking: ${coworkSessionId}`);
        this.imSessionIds.add(coworkSessionId);
        console.log(`[WsChannelHandler] Session added to tracking, imSessionIds size: ${this.imSessionIds.size}`);
      }
    }

    const imMessage: IMMessage = {
      platform: 'ws-channel' as Platform,
      messageId: `${message.request_id}_${Date.now()}`,
      senderId: 'user',
      senderName: '用户',
      content: messageItem.message,
      chatType: 'direct',
      timestamp: Date.now(),
      attachments: undefined
    };

    const formattedContent = this.formatMessageWithMedia(imMessage);

    const directScheduledTaskRequest = this.createScheduledTask && this.detectScheduledTaskRequest
      ? await this.detectScheduledTaskRequest(imMessage)
      : null;

    if (directScheduledTaskRequest && this.createScheduledTask) {
      return this.handleDirectScheduledTaskRequest(
        coworkSessionId,
        imMessage,
        formattedContent,
        directScheduledTaskRequest
      );
    }

    const responsePromise = this.createAccumulatorPromise(
      message.request_id,
      coworkSessionId
    );

    const isActive = this.coworkRuntime.isSessionActive(coworkSessionId);
    const systemPrompt = await this.buildSystemPromptWithSkills();

    if (isActive) {
      await this.coworkRuntime.continueSession(coworkSessionId, formattedContent, {
        systemPrompt,
      });
    } else {
      await this.coworkRuntime.startSession(coworkSessionId, formattedContent, {
        systemPrompt,
      });
    }

    return responsePromise;
  }

  private async createNewCoworkSession(messageContent?: string, sessionId?: string): Promise<string> {
    const config = this.coworkStore.getConfig();
    const selectedWorkspaceRoot = (config.workingDirectory || '').trim();
    if (!selectedWorkspaceRoot) {
      throw new Error('请先选择任务文件夹');
    }

    const taskWorkingDirectory = this.resolveTaskWorkingDirectory(selectedWorkspaceRoot);
    let title = 'WS Channel';
    if (messageContent) {
      const trimmedContent = messageContent.trim();
      title = `${trimmedContent.length > 32 ? trimmedContent.substring(0, 32) : trimmedContent}`;
    }
    const systemPrompt = await this.buildSystemPromptWithSkills();

    const session = this.coworkStore.createSession(
      title,
      taskWorkingDirectory,
      systemPrompt,
      config.executionMode || 'local',
      [],
      'main',
      sessionId,
    );

    return session.id;
  }

  

  private resolveTaskWorkingDirectory(selectedWorkspaceRoot: string): string {
    // 简化实现，实际应该解析任务工作目录
    return selectedWorkspaceRoot;
  }

  private async buildSystemPromptWithSkills(): Promise<string> {
    const basePrompt = '你是一个智能助手，通过 WebSocket 与用户交流。';
    const skillsPrompt = await this.getSkillsPrompt?.();
    if (skillsPrompt) {
      return `${basePrompt}\n\n${skillsPrompt}`;
    }
    return basePrompt;
  }

  // ==================== 消息累积器 ====================

  private createAccumulatorPromise(
    requestId: string,
    sessionId: string
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.cleanupAccumulator(sessionId);
        reject(new Error('消息处理超时'));
      }, ACCUMULATOR_TIMEOUT_MS);

      this.messageAccumulators.set(sessionId, {
        requestId,
        messages: [],
        resolve,
        reject,
        timeoutId,
      });
    });
  }

  private cleanupAccumulator(sessionId: string): void {
    const accumulator = this.messageAccumulators.get(sessionId);
    if (accumulator?.timeoutId) {
      clearTimeout(accumulator.timeoutId);
    }
    this.messageAccumulators.delete(sessionId);
  }

  // ==================== 事件处理器 ====================

  private handleMessage(sessionId: string, message: CoworkMessage): void {
    const tracked = this.ensureTrackedSession(sessionId);
    if (!tracked) return;

    const accumulator = this.messageAccumulators.get(sessionId);
    if (accumulator) {
      accumulator.messages.push(message);
    }

    if (message.type === 'assistant' && message.content) {
      this.sendToWs({
        request_id: accumulator?.requestId || `update_${Date.now()}`,
        cmd: 'im_message_update',
        params: {
          sessionId,
          content: message.content,
          isFinal: false,
        },
      });
    }
  }

  private handleMessageUpdate(sessionId: string, messageId: string, content: string): void {
    const tracked = this.ensureTrackedSession(sessionId);
    if (!tracked) return;

    const accumulator = this.messageAccumulators.get(sessionId);
    if (accumulator && content) {
      const lastMsg = accumulator.messages[accumulator.messages.length - 1];
      if (lastMsg && lastMsg.type === 'assistant') {
        lastMsg.content = content;
      }

      this.sendToWs({
        request_id: accumulator?.requestId || `update_${Date.now()}`,
        cmd: 'im_message_update',
        params: {
          sessionId,
          content,
          isFinal: false,
        },
      });
    }
  }

  private handlePermissionRequest(sessionId: string, request: PermissionRequest): void {
    const tracked = this.ensureTrackedSession(sessionId);
    if (!tracked) return;

    this.sendToWs({
      request_id: `perm_${request.requestId}`,
      cmd: 'im_permission_request',
      params: {
        sessionId,
        requestId: request.requestId,
        toolName: request.toolName || 'unknown',
        description: JSON.stringify(request.toolInput || {}),
        timeoutMs: PERMISSION_CONFIRM_TIMEOUT_MS,
      },
    });

    const timeoutId = setTimeout(() => {
      const pending = this.pendingPermissions.get(request.requestId);
      if (pending && pending.request.requestId === request.requestId) {
        this.clearPendingPermission(request.requestId);
        this.coworkRuntime.respondToPermission(request.requestId, {
          behavior: 'deny',
          message: '权限请求超时',
        });
      }
    }, PERMISSION_CONFIRM_TIMEOUT_MS);

    this.pendingPermissions.set(request.requestId, {
      requestId: request.requestId,
      sessionId,
      request,
      timeoutId,
    });
  }

  /**
   * 处理来自 WebSocket 的权限响应
   */
  handlePermissionResponse(response: WsChannelPermissionResponse): void {
    const { requestId, approved, message } = response.params;
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;

    this.clearPendingPermission(requestId);

    const result: PermissionResult = {
      behavior: approved ? 'allow' : 'deny',
      message: message || (approved ? '已批准' : '已拒绝'),
    };

    this.coworkRuntime.respondToPermission(requestId, result);
  }

  /**
   * 处理获取聊天列表请求
   */
  handleGetChatList(requestId: string): void {
    const allSessions = this.coworkStore.listSessions();
    const imSessions = allSessions
      .filter(session => this.imSessionIds.has(session.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 50)
      .map(session => ({
        sessionId: session.id,
        title: session.title,
        updatedAt: session.updatedAt,
      }));

    this.sendToWs({
      request_id: requestId,
      cmd: 'im_chat_list',
      params: {
        chats: imSessions,
      },
    });
  }

  /**
   * 处理获取会话内容请求
   */
  handleGetItemContent(requestId: string, payload: WsChannelGetItemContent): void {
    const { sessionId } = payload.params;

    if (!sessionId) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'get_im_item_content_result',
        params: {
          sessionId: '',
          messages: [],
        },
      });
      return;
    }

    const session = this.coworkStore.getSession(sessionId);
    if (!session) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'get_im_item_content_result',
        params: {
          sessionId,
          messages: [],
        },
      });
      return;
    }

    const messages = session.messages.map(msg => ({
      messageId: msg.id,
      role: msg.type === 'user' ? 'user' : 'assistant',
      content: msg.content || '',
      timestamp: msg.timestamp,
    }));

    console.log(`[WsChannelHandler] 获取会话内容:`, JSON.stringify({
      sessionId,
      messageCount: messages.length,
    }, null, 2));

    this.sendToWs({
      request_id: requestId,
      cmd: 'get_im_item_content_result',
      params: {
        sessionId,
        messages,
      },
    });
  }

  /**
   * 处理修改会话请求
   */
  handleChatEdit(requestId: string, payload: WsChannelChatEdit): void {
    const { sessionId, title } = payload.params;

    if (!sessionId) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_edit_result',
        params: {
          sessionId: sessionId || '',
          success: false,
          message: '缺少 sessionId 参数',
        },
      });
      return;
    }

    const session = this.coworkStore.getSession(sessionId);
    if (!session) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_edit_result',
        params: {
          sessionId,
          success: false,
          message: '会话不存在',
        },
      });
      return;
    }

    try {
      if (title !== undefined) {
        this.coworkStore.updateSession(sessionId, { title });
      }
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_edit_result',
        params: {
          sessionId,
          success: true,
          message: '修改成功',
        },
      });
    } catch (error) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_edit_result',
        params: {
          sessionId,
          success: false,
          message: error instanceof Error ? error.message : '修改失败',
        },
      });
    }
  }

  /**
   * 处理删除会话请求
   */
  handleChatDelete(requestId: string, payload: WsChannelChatDelete): void {
    const { sessionId } = payload.params;

    if (!sessionId) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_delete_result',
        params: {
          sessionId: sessionId || '',
          success: false,
          message: '缺少 sessionId 参数',
        },
      });
      return;
    }

    const session = this.coworkStore.getSession(sessionId);
    if (!session) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_delete_result',
        params: {
          sessionId,
          success: false,
          message: '会话不存在',
        },
      });
      return;
    }

    try {
      this.coworkStore.deleteSession(sessionId);
      this.imSessionIds.delete(sessionId);
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_delete_result',
        params: {
          sessionId,
          success: true,
          message: '删除成功',
        },
      });
    } catch (error) {
      this.sendToWs({
        request_id: requestId,
        cmd: 'im_chat_delete_result',
        params: {
          sessionId,
          success: false,
          message: error instanceof Error ? error.message : '删除失败',
        },
      });
    }
  }

  private clearPendingPermission(requestId: string): void {
    const pending = this.pendingPermissions.get(requestId);
    if (pending?.timeoutId) {
      clearTimeout(pending.timeoutId);
    }
    this.pendingPermissions.delete(requestId);
  }

  private handleComplete(sessionId: string, _claudeSessionId: string | null): void {
    console.log(`[WsChannelHandler] handleComplete called for session: ${sessionId}`);
    
    const tracked = this.ensureTrackedSession(sessionId);
    console.log(`[WsChannelHandler] Session tracked: ${tracked}`);

    const accumulator = this.messageAccumulators.get(sessionId);
    console.log(`[WsChannelHandler] Accumulator found: ${!!accumulator}`);
    
    // 如果会话未被追踪但有 accumulator，清理定时器防止超时错误
    if (!tracked && accumulator) {
      console.log(`[WsChannelHandler] Session not tracked but accumulator exists, cleaning up`);
      this.cleanupAccumulator(sessionId);
      return;
    }
    
    if (!tracked) {
      console.log(`[WsChannelHandler] Session not tracked, returning`);
      return;
    }
    
    if (!accumulator) {
      console.log(`[WsChannelHandler] No accumulator, returning`);
      return;
    }

    const session = this.coworkStore.getSession(sessionId);
    const storeMessages = session?.messages ?? [];
    const messages = storeMessages.length > 0 ? storeMessages : accumulator.messages;

    const replyText = this.formatReply(sessionId, messages);

    console.log(`[WsChannelHandler] 会话完成:`, JSON.stringify({
      sessionId,
      messageCount: messages.length,
      replyLength: replyText.length,
      reply: replyText,
      usedStoreMessages: storeMessages.length > 0,
    }, null, 2));

    this.cleanupAccumulator(sessionId);

    console.log(`[WsChannelHandler] Sending claw_notification to client:`, JSON.stringify({
      request_id: accumulator.requestId,
      cmd: 'claw_notification',
      params: {
        sessionid: sessionId,
        reply: replyText,
      },
    }));
    
    const sent = this.sendToWs({
      request_id: accumulator.requestId,
      cmd: 'claw_notification',
      params: {
        sessionid: sessionId,
        reply: replyText,
      },
    });
    
    console.log(`[WsChannelHandler] Message sent successfully: ${sent}`);

    accumulator.resolve?.(replyText);
  }

  private handleError(sessionId: string, error: string): void {
    if (!this.ensureTrackedSession(sessionId)) return;

    this.clearPendingPermissionsBySessionId(sessionId);
    const accumulator = this.messageAccumulators.get(sessionId);
    if (accumulator) {
      this.cleanupAccumulator(sessionId);
      accumulator.reject?.(new Error(error));

      this.sendToWs({
        request_id: accumulator.requestId,
        cmd: 'im_error',
        params: {
          sessionId,
          error,
        },
      });
    }
  }

  private handleSessionStopped(sessionId: string): void {
    if (!this.ensureTrackedSession(sessionId)) return;

    this.clearPendingPermissionsBySessionId(sessionId);
    const accumulator = this.messageAccumulators.get(sessionId);
    if (!accumulator) return;

    const partialReply = this.formatReply(sessionId, accumulator.messages);
    this.cleanupAccumulator(sessionId);

    this.sendToWs({
      request_id: accumulator.requestId,
      cmd: 'im_session_stopped',
      params: {
        sessionId,
        partialReply: partialReply || t('imSessionStoppedReply'),
      },
    });

    accumulator.resolve?.(partialReply || t('imSessionStoppedReply'));
  }

  private clearPendingPermissionsBySessionId(sessionId: string): void {
    for (const [requestId, pending] of this.pendingPermissions.entries()) {
      if (pending.sessionId === sessionId) {
        this.clearPendingPermission(requestId);
      }
    }
  }

  // ==================== 定时任务处理 ====================

  private async handleDirectScheduledTaskRequest(
    sessionId: string,
    message: IMMessage,
    formattedContent: string,
    request: ParsedIMScheduledTaskRequest
  ): Promise<string> {
    if (!this.createScheduledTask) {
      return '定时任务功能不可用';
    }

    try {
      const result = await this.createScheduledTask({
        sessionId,
        message,
        request,
      });

      return `定时任务 "${result.name}" 已创建，将在 ${result.scheduleAt} 执行`;
    } catch (error) {
      console.error('[WsChannelHandler] Failed to create scheduled task:', error);
      return `创建定时任务失败: ${error}`;
    }
  }

  // ==================== 消息格式化 ====================

  private formatMessageWithMedia(message: IMMessage): string {
    let content = message.content;

    if (message.attachments && message.attachments.length > 0) {
      const mediaInfo = message.attachments.map((att) => {
        const parts = [`类型: ${att.type}`, `路径: ${att.localPath}`];
        if (att.fileName) parts.push(`文件名: ${att.fileName}`);
        if (att.mimeType) parts.push(`MIME: ${att.mimeType}`);
        if (att.width && att.height) parts.push(`尺寸: ${att.width}x${att.height}`);
        if (att.duration) parts.push(`时长: ${att.duration}秒`);
        if (att.fileSize) parts.push(`大小: ${(att.fileSize / 1024).toFixed(1)}KB`);
        return `- ${parts.join(', ')}`;
      }).join('\n');

      content += `\n\n[媒体附件]\n${mediaInfo}`;
    }

    return content;
  }

  private formatReply(sessionId: string, messages: CoworkMessage[]): string {
    const analysis = analyzeIMReply(messages);

    if (analysis.guardApplied) {
      console.warn('[WsChannelHandler] Guarded misleading reminder reply without successful cron.add', JSON.stringify({
        sessionId,
        attemptedCronAdds: analysis.attemptedCronAdds,
        successfulCronAdds: analysis.successfulCronAdds,
        lastCronAddError: analysis.lastCronAddError,
        assistantText: analysis.assistantText,
      }));
    }

    return analysis.text;
  }

  // ==================== 工具方法 ====================

  private isSessionNotFoundError(error: unknown): boolean {
    if (error instanceof Error) {
      return error.message.includes('session not found') ||
             error.message.includes('会话不存在');
    }
    return false;
  }

  // ==================== 清理 ====================

  destroy(): void {
    this.coworkRuntime.off('message', this.onMessage);
    this.coworkRuntime.off('messageUpdate', this.onMessageUpdate);
    this.coworkRuntime.off('permissionRequest', this.onPermissionRequest);
    this.coworkRuntime.off('complete', this.onComplete);
    this.coworkRuntime.off('error', this.onError);
    this.coworkRuntime.off('sessionStopped', this.onSessionStopped);

    for (const accumulator of this.messageAccumulators.values()) {
      if (accumulator.timeoutId) {
        clearTimeout(accumulator.timeoutId);
      }
    }
    this.messageAccumulators.clear();
    this.pendingPermissions.clear();
  }
}
