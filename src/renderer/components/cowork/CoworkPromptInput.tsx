import { CheckIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { ChevronDownIcon, FolderIcon, MicrophoneIcon, PaperAirplaneIcon, StopIcon } from '@heroicons/react/24/solid';
import React, { useCallback,useEffect, useRef, useState } from 'react';
import { useDispatch,useSelector } from 'react-redux';

import { waoApi } from '../../api/wao';
import { defaultConfig } from '../../config';
import { agentService } from '../../services/agent';
import { configService } from '../../services/config';
import { i18nService } from '../../services/i18n';
import { skillService } from '../../services/skill';
import { RootState } from '../../store';
import { makeSelectDraftPromptByKey, makeSelectDraftAttachmentsByKey } from '../../store/selectors/coworkSelectors';
import { addDraftAttachment, clearDraftAttachments, type DraftAttachment, setDraftAttachments, setDraftPrompt } from '../../store/slices/coworkSlice';
import { setSkills, toggleActiveSkill } from '../../store/slices/skillSlice';
import { CoworkImageAttachment } from '../../types/cowork';
import { Skill } from '../../types/skill';
import { toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getCompactFolderName } from '../../utils/path';
import PaperClipIcon from '../icons/PaperClipIcon';
import XMarkIcon from '../icons/XMarkIcon';
import ModelSelector from '../ModelSelector';
import { ActiveSkillBadge,SkillsButton } from '../skills';
import { resolveAgentModelSelection } from './agentModelSelection';
import AttachmentCard from './AttachmentCard';
import FolderSelectorPopover from './FolderSelectorPopover';

// CoworkAttachment is aliased from the Redux-persisted DraftAttachment type
// so that attachment state survives view switches (cowork ↔ skills, etc.)
type CoworkAttachment = DraftAttachment;


const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.tiff', '.tif', '.ico', '.avif']);

const isImagePath = (filePath: string): boolean => {
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return false;
  const ext = filePath.slice(dotIndex).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
};

const isImageMimeType = (mimeType: string): boolean => {
  return mimeType.startsWith('image/');
};

const extractBase64FromDataUrl = (dataUrl: string): { mimeType: string; base64Data: string } | null => {
  const match = /^data:(.+);base64,(.*)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
};

const getFileNameFromPath = (path: string): string => {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
};

const getSkillDirectoryFromPath = (skillPath: string): string => {
  const normalized = skillPath.trim().replace(/\\/g, '/');
  return normalized.replace(/\/SKILL\.md$/i, '') || normalized;
};

const buildInlinedSkillPrompt = (skill: Skill): string => {
  const skillDirectory = getSkillDirectoryFromPath(skill.skillPath);
  return [
    `## Skill: ${skill.name}`,
    '<skill_context>',
    `  <location>${skill.skillPath}</location>`,
    `  <directory>${skillDirectory}</directory>`,
    '  <path_rules>',
    '    Resolve relative file references from this skill against <directory>.',
    '    Do not assume skills are under the current workspace directory.',
    '  </path_rules>',
    '</skill_context>',
    '',
    skill.prompt,
  ].join('\n');
};

const SEND_SHORTCUT_OPTIONS = [
  { value: 'Enter', label: 'Enter', labelMac: 'Enter' },
  { value: 'Shift+Enter', label: 'Shift+Enter', labelMac: 'Shift+Enter' },
  { value: 'Ctrl+Enter', label: 'Ctrl+Enter', labelMac: 'Cmd+Enter' },
  { value: 'Alt+Enter', label: 'Alt+Enter', labelMac: 'Option+Enter' },
] as const;

const isMacPlatform = navigator.platform.includes('Mac');
const VOICE_SAMPLE_RATE = 16000;
const VOICE_FRAME_INTERVAL_MS = 40;
const VOICE_FRAME_SIZE_BYTES = 1280;

interface AsrTokenResponseLike {
  data?: unknown;
  [key: string]: unknown;
}


const concatUint8Arrays = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  const merged = new Uint8Array(left.length + right.length);
  merged.set(left, 0);
  merged.set(right, left.length);
  return merged;
};

const floatToInt16Bytes = (input: Float32Array): Uint8Array => {
  const bytes = new Uint8Array(input.length * 2);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    const value = Math.round(int16);
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >> 8) & 0xff;
  }
  return bytes;
};

const downsampleTo16k = (input: Float32Array, inputSampleRate: number): Float32Array => {
  if (inputSampleRate === VOICE_SAMPLE_RATE) {
    return input;
  }
  if (inputSampleRate <= 0) {
    return input;
  }
  const ratio = inputSampleRate / VOICE_SAMPLE_RATE;
  if (ratio <= 1) {
    return input;
  }
  const length = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const sourceIndex = Math.min(input.length - 1, Math.round(i * ratio));
    result[i] = input[sourceIndex];
  }
  return result;
};

const normalizeTranscript = (text: string): string => text.replace(/\s+/g, ' ').trim();

const extractErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error ?? '');
};

interface AsrPacketLike {
  action?: string;
  code?: string | number;
  data?: unknown;
  desc?: string;
  sid?: string;
  msg_type?: string;
  res_type?: string;
}

const tryParseJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

interface AsrCwItem {
  w?: string;
}

interface AsrWsItem {
  cw?: Array<AsrCwItem>;
}

interface AsrRtItem {
  ws?: Array<AsrWsItem>;
}

interface AsrStItem {
  rt?: Array<AsrRtItem>;
  type?: string;
}

interface AsrCnItem {
  st?: AsrStItem;
}

interface AsrDataItem {
  cn?: AsrCnItem;
  src?: string;
}

const extractSentenceFromAsrData = (data: unknown): { sentence: string; isFinal: boolean } => {
  const parsed = tryParseJson(data) as AsrDataItem | string | null;
  
  if (!parsed || typeof parsed === 'string') {
    return {
      sentence: normalizeTranscript(typeof parsed === 'string' ? parsed : ''),
      isFinal: false,
    };
  }
  
  const cn = parsed.cn;
  if (!cn?.st) {
    return {
      sentence: normalizeTranscript(typeof parsed.src === 'string' ? parsed.src : ''),
      isFinal: false,
    };
  }
  
  const st = cn.st;
  const isFinal = st.type === '0';
  
  let sentence = '';
  const rtArray = st.rt ?? [];
  
  for (const rtItem of rtArray) {
    const wsArray = rtItem.ws ?? [];
    for (const wsItem of wsArray) {
      const cwArray = wsItem.cw ?? [];
      for (const cwItem of cwArray) {
        sentence += cwItem.w ?? '';
      }
    }
  }
  
  return {
    sentence: normalizeTranscript(sentence || (typeof parsed.src === 'string' ? parsed.src : '')),
    isFinal,
  };
};

const findWsUrl = (payload: unknown): string | null => {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
      return trimmed;
    }
    return null;
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = findWsUrl(item);
      if (found) return found;
    }
    return null;
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const directKeys = ['url', 'ws_url', 'wsUrl', 'websocket_url', 'websocketUrl'];
    for (const key of directKeys) {
      const value = record[key];
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
          return trimmed;
        }
      }
    }
    for (const value of Object.values(record)) {
      const found = findWsUrl(value);
      if (found) return found;
    }
  }
  return null;
};


const findFirstStringByKeys = (payload: unknown, keys: string[]): string => {
  if (typeof payload === 'string') return '';
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const value = findFirstStringByKeys(item, keys);
      if (value) return value;
    }
    return '';
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
    for (const value of Object.values(record)) {
      const found = findFirstStringByKeys(value, keys);
      if (found) return found;
    }
  }
  return '';
};

const normalizeAsrPath = (path: string): string => {
  const trimmed = path.trim();
  if (!trimmed) return '/v1/ws';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
};

const resolveAsrWsUrl = async (response: AsrTokenResponseLike): Promise<string> => {
  const payload = response.data ?? response;
  const wsUrlFromResponse = findWsUrl(payload);
  if (wsUrlFromResponse) {
    return wsUrlFromResponse;
  }

  const host = findFirstStringByKeys(payload, ['host']) || 'rtasr.xfyun.cn';
  const path = normalizeAsrPath(findFirstStringByKeys(payload, ['path']));
  const appId = findFirstStringByKeys(payload, ['appid', 'appId']);
  const ts = findFirstStringByKeys(payload, ['ts']);
  const signa = findFirstStringByKeys(payload, ['signa']);
  if (appId && ts && signa) {
    return `wss://${host}${path}?appid=${encodeURIComponent(appId)}&ts=${encodeURIComponent(ts)}&signa=${encodeURIComponent(signa)}`;
  }

  throw new Error('ASR token response does not contain websocket url');
};

const getSendShortcutLabel = (value: string): string => {
  const option = SEND_SHORTCUT_OPTIONS.find(o => o.value === value);
  if (!option) return value;
  return isMacPlatform ? option.labelMac : option.label;
};

export interface CoworkPromptInputRef {
  /** 设置输入框值 */
  setValue: (value: string) => void;
  /** 设置图片附件（用于重新编辑消息时还原图片） */
  setImageAttachments: (images: CoworkImageAttachment[]) => void;
  /** 聚焦输入框 */
  focus: () => void;
}

interface CoworkPromptInputProps {
  onSubmit: (prompt: string, skillPrompt?: string, imageAttachments?: CoworkImageAttachment[]) => boolean | void | Promise<boolean | void>;
  onStop?: () => void;
  isStreaming?: boolean;
  placeholder?: string;
  disabled?: boolean;
  size?: 'normal' | 'large';
  workingDirectory?: string;
  onWorkingDirectoryChange?: (dir: string) => void;
  showFolderSelector?: boolean;
  showModelSelector?: boolean;
  onManageSkills?: () => void;
  sessionId?: string;
  /** When true, hides attachment/skill buttons but keeps the input box visible (disabled) */
  remoteManaged?: boolean;
}

const CoworkPromptInput = React.forwardRef<CoworkPromptInputRef, CoworkPromptInputProps>(
  (props, ref) => {
    const {
      onSubmit,
      onStop,
      isStreaming = false,
      placeholder = 'Enter your task...',
      disabled = false,
      size = 'normal',
      workingDirectory = '',
      onWorkingDirectoryChange,
      showFolderSelector = false,
      showModelSelector = false,
      onManageSkills,
      sessionId,
      remoteManaged = false,
    } = props;
    const dispatch = useDispatch();
    const draftKey = sessionId || '__home__';
    const selectDraftPromptByKey = React.useMemo(() => makeSelectDraftPromptByKey(), []);
    const selectDraftAttachmentsByKey = React.useMemo(() => makeSelectDraftAttachmentsByKey(), []);
    const draftPrompt = useSelector((state: RootState) => selectDraftPromptByKey(state, draftKey));
    const attachments = useSelector((state: RootState) => selectDraftAttachmentsByKey(state, draftKey)) as CoworkAttachment[];
    const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
    const agents = useSelector((state: RootState) => state.agent.agents);
    const coworkAgentEngine = useSelector((state: RootState) => state.cowork.config.agentEngine);
    const availableModels = useSelector((state: RootState) => state.model.availableModels);
    const globalSelectedModel = useSelector((state: RootState) => state.model.selectedModel);
    const [value, setValue] = useState(draftPrompt);
    const [showFolderMenu, setShowFolderMenu] = useState(false);
    const [showFolderRequiredWarning, setShowFolderRequiredWarning] = useState(false);
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [isAddingFile, setIsAddingFile] = useState(false);
    const [imageVisionHint, setImageVisionHint] = useState(false);
    const [isVoiceRecording, setIsVoiceRecording] = useState(false);
    const [isVoiceLoading, setIsVoiceLoading] = useState(false);
    const [voiceInputErrorKey, setVoiceInputErrorKey] = useState<string | null>(null);
    const [voiceInputErrorDetail, setVoiceInputErrorDetail] = useState('');

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const folderButtonRef = useRef<HTMLButtonElement>(null);
    const dragDepthRef = useRef(0);
    const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const websocketRef = useRef<WebSocket | null>(null);
    const mediaStreamRef = useRef<MediaStream | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const audioProcessorRef = useRef<ScriptProcessorNode | null>(null);
    const sendTimerRef = useRef<number | null>(null);
    const pendingAudioBytesRef = useRef<Uint8Array>(new Uint8Array(0));
    const isVoiceRecordingRef = useRef(false);
    const asrSessionIdRef = useRef('');
    const voiceInputBaseRef = useRef('');
    const liveTranscriptRef = useRef('');
    const voiceToggleDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // 暴露方法给父组件
  React.useImperativeHandle(ref, () => ({
    setValue: (newValue: string) => {
      setValue(newValue);
      // 触发自动调整高度
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (textarea) {
          textarea.style.height = 'auto';
          textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight)}px`;
        }
      });
    },
    setImageAttachments: (images: CoworkImageAttachment[]) => {
      const newAttachments: CoworkAttachment[] = images.map((img, idx) => ({
        path: `inline:${img.name}:reedit-${Date.now()}-${idx}`,
        name: img.name,
        isImage: true,
        dataUrl: `data:${img.mimeType};base64,${img.base64Data}`,
      }));
      dispatch(setDraftAttachments({ draftKey, attachments: newAttachments }));
    },
    focus: () => {
      textareaRef.current?.focus();
    },
  }));

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const currentAgent = agents.find((agent) => agent.id === currentAgentId);
  const {
    selectedModel: agentSelectedModel,
    hasInvalidExplicitModel: agentModelIsInvalid,
  } = resolveAgentModelSelection({
    agentModel: currentAgent?.model ?? '',
    availableModels,
    fallbackModel: globalSelectedModel,
    engine: coworkAgentEngine,
  });

  const isLarge = size === 'large';
  const minHeight = isLarge ? 60 : 24;
  const maxHeight = isLarge ? 200 : 200;

  // Load skills on mount
  useEffect(() => {
    const loadSkills = async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    };
    loadSkills();
  }, [dispatch]);

  useEffect(() => {
    const unsubscribe = skillService.onSkillsChanged(async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    });
    return () => {
      unsubscribe();
    };
  }, [dispatch]);

  // Auto-resize textarea
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight)}px`;
    }
  }, [value, minHeight, maxHeight]);

  useEffect(() => {
    const handleFocusInput = (event: Event) => {
      const detail = (event as CustomEvent<{ clear?: boolean }>).detail;
      const shouldClear = detail?.clear ?? true;
      if (shouldClear) {
        setValue('');
        dispatch(clearDraftAttachments(draftKey));
      }
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    };
    window.addEventListener('cowork:focus-input', handleFocusInput);
    return () => {
      window.removeEventListener('cowork:focus-input', handleFocusInput);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
    };
  }, [dispatch, draftKey]);

  useEffect(() => {
    if (workingDirectory?.trim()) {
      setShowFolderRequiredWarning(false);
    }
  }, [workingDirectory]);

  useEffect(() => {
    isVoiceRecordingRef.current = isVoiceRecording;
  }, [isVoiceRecording]);

  const cleanupAudioPipeline = useCallback(() => {
    if (sendTimerRef.current !== null) {
      window.clearInterval(sendTimerRef.current);
      sendTimerRef.current = null;
    }
    if (audioProcessorRef.current) {
      audioProcessorRef.current.onaudioprocess = null;
      audioProcessorRef.current.disconnect();
      audioProcessorRef.current = null;
    }
    if (audioSourceRef.current) {
      audioSourceRef.current.disconnect();
      audioSourceRef.current = null;
    }
    if (audioContextRef.current) {
      void audioContextRef.current.close();
      audioContextRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    pendingAudioBytesRef.current = new Uint8Array(0);
  }, []);

  const stopVoiceInput = useCallback((options?: { sendLastFrame?: boolean; closeSocket?: boolean }) => {
    const { sendLastFrame = true, closeSocket = true } = options ?? {};
    const ws = websocketRef.current;

    if (sendLastFrame && ws && ws.readyState === WebSocket.OPEN) {
      const endPayload = asrSessionIdRef.current
        ? { end: true, sessionId: asrSessionIdRef.current }
        : { end: true };
      const endMarkerText = JSON.stringify(endPayload);
      const endMarker = new TextEncoder().encode(endMarkerText);
      console.log('[CoworkPromptInput] asr send end marker:', { payload: endPayload, bytes: endMarker.length });
      ws.send(endMarker);
      pendingAudioBytesRef.current = new Uint8Array(0);
    }

    cleanupAudioPipeline();

    if (closeSocket && ws) {
      ws.onmessage = null;
      ws.close(1000, 'client-stop');
    }
    websocketRef.current = null;
    setIsVoiceRecording(false);
    setIsVoiceLoading(false);
    isVoiceRecordingRef.current = false;
    asrSessionIdRef.current = '';
    liveTranscriptRef.current = '';
  }, [cleanupAudioPipeline]);

  useEffect(() => {
    return () => {
      stopVoiceInput({ sendLastFrame: false, closeSocket: true });
    };
  }, [stopVoiceInput]);

  // Sync value from draft when sessionId changes
  useEffect(() => {
    setValue(draftPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]); // intentionally omit draftPrompt to only trigger on session switch

  useEffect(() => {
    if (value !== draftPrompt) {
      const timer = setTimeout(() => {
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: value }));
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [value, draftPrompt, dispatch, draftKey]);

  const handleVoiceInputToggle = useCallback(async () => {
    if (disabled || isStreaming) return;
    if (voiceToggleDebounceRef.current) return;

    voiceToggleDebounceRef.current = setTimeout(() => {
      voiceToggleDebounceRef.current = null;
    }, 500);

    if (isVoiceRecordingRef.current) {
      stopVoiceInput();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceInputErrorKey('coworkVoiceErrorUnsupported');
      setVoiceInputErrorDetail('Browser does not support getUserMedia');
      return;
    }

    setVoiceInputErrorKey(null);
    setVoiceInputErrorDetail('');
    setIsVoiceLoading(true);
    isVoiceRecordingRef.current = true;
    pendingAudioBytesRef.current = new Uint8Array(0);
    asrSessionIdRef.current = '';
    voiceInputBaseRef.current = value;
    liveTranscriptRef.current = '';

    try {
      const asrTokenPayload = {
        lang: 'autodialect',
        audio_encode: 'pcm_s16le',
        samplerate: '16000',
      };
      console.log('[CoworkPromptInput] asr token request payload:', asrTokenPayload);
      const tokenResponse = await waoApi.getXunfeiAsrAuthToken(asrTokenPayload);
      console.log('[CoworkPromptInput] asr token raw response:', tokenResponse);
      const asrWsUrl = await resolveAsrWsUrl(tokenResponse as AsrTokenResponseLike);
      console.log('[CoworkPromptInput] asr websocket url resolved:', asrWsUrl);

      if (!isVoiceRecordingRef.current) {
        setIsVoiceLoading(false);
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true,
        },
      });

      if (!isVoiceRecordingRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        setIsVoiceLoading(false);
        return;
      }

      mediaStreamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      audioSourceRef.current = source;
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      audioProcessorRef.current = processor;
      source.connect(processor);
      processor.connect(audioContext.destination);

      processor.onaudioprocess = (event) => {
        if (!isVoiceRecordingRef.current) return;
        const inputData = event.inputBuffer.getChannelData(0);
        const downsampled = downsampleTo16k(inputData, audioContext.sampleRate);
        const pcmBytes = floatToInt16Bytes(downsampled);
        pendingAudioBytesRef.current = concatUint8Arrays(pendingAudioBytesRef.current, pcmBytes);
      };

      const ws = new WebSocket(asrWsUrl);
      websocketRef.current = ws;

      const sendAudioFrame = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        while (pendingAudioBytesRef.current.length >= VOICE_FRAME_SIZE_BYTES) {
          const frameChunk = pendingAudioBytesRef.current.slice(0, VOICE_FRAME_SIZE_BYTES);
          pendingAudioBytesRef.current = pendingAudioBytesRef.current.slice(VOICE_FRAME_SIZE_BYTES);
          ws.send(frameChunk);
          console.log('[CoworkPromptInput] asr send frame:', {
            bytes: frameChunk.length,
            bufferedBytes: pendingAudioBytesRef.current.length,
          });
        }
      };

      ws.onopen = () => {
        console.log('[CoworkPromptInput] asr websocket open:', {
          url: asrWsUrl,
          frameIntervalMs: VOICE_FRAME_INTERVAL_MS,
          frameSizeBytes: VOICE_FRAME_SIZE_BYTES,
          sampleRate: VOICE_SAMPLE_RATE,
        });
        setVoiceInputErrorKey(null);
        setVoiceInputErrorDetail('');
        setIsVoiceLoading(false);
        setIsVoiceRecording(true);
        sendTimerRef.current = window.setInterval(sendAudioFrame, VOICE_FRAME_INTERVAL_MS);
      };
      ws.onmessage = (event) => {
        if (!isVoiceRecordingRef.current) return;
        console.log('[CoworkPromptInput] asr recv raw:', event.data);
        try {
          const message = JSON.parse(String(event.data)) as AsrPacketLike;
          if (typeof message.sid === 'string' && message.sid.trim()) {
            asrSessionIdRef.current = message.sid.trim();
          }
          if (message.action === 'error') {
            console.error('[CoworkPromptInput] asr recv error packet:', message);
            setVoiceInputErrorKey('coworkVoiceErrorUnknown');
            setVoiceInputErrorDetail(
              `ASR action=error code=${String(message.code ?? '')} desc=${message.desc ?? ''} sid=${message.sid ?? ''}`.trim()
            );
            return;
          }
          if (message.code !== undefined && String(message.code) !== '0') {
            console.error('[CoworkPromptInput] asr recv error packet:', message);
            setVoiceInputErrorKey('coworkVoiceErrorUnknown');
            setVoiceInputErrorDetail(
              `ASR code=${String(message.code ?? '')} desc=${message.desc ?? ''} sid=${message.sid ?? ''} action=${message.action ?? ''}`.trim()
            );
            return;
          }
          if (message.msg_type && message.msg_type !== 'result') return;
          if (message.action && !['result', 'started'].includes(message.action)) return;

          const { sentence, isFinal } = extractSentenceFromAsrData(message.data);
          if (!sentence) return;

          liveTranscriptRef.current = sentence;
          const baseText = voiceInputBaseRef.current;
          const newText = baseText ? baseText + sentence : sentence;
          setValue(newText);
          
          if (isFinal) {
            voiceInputBaseRef.current = newText;
            liveTranscriptRef.current = '';
          }
          
          setVoiceInputErrorKey(null);
          setVoiceInputErrorDetail('');
        } catch (parseError) {
          console.warn('[CoworkPromptInput] Failed to parse asr websocket message:', parseError);
          setVoiceInputErrorKey('coworkVoiceErrorUnknown');
          setVoiceInputErrorDetail(`ASR message parse failed: ${extractErrorMessage(parseError)}`);
        }
      };
      ws.onerror = () => {
        console.error('[CoworkPromptInput] asr websocket error event');
        setVoiceInputErrorKey('coworkVoiceErrorUnknown');
        setVoiceInputErrorDetail('WebSocket error event triggered before/without valid server response');
      };
      ws.onclose = (event) => {
        console.log('[CoworkPromptInput] asr websocket closed:', {
          code: event.code,
          reason: event.reason,
          wasClean: event.wasClean,
        });
        setIsVoiceLoading(false);
        if (event.code !== 1000 && isVoiceRecordingRef.current) {
          setVoiceInputErrorKey('coworkVoiceErrorUnknown');
          setVoiceInputErrorDetail(`WebSocket closed: code=${event.code} reason=${event.reason || 'none'}`);
        }
        if (isVoiceRecordingRef.current) {
          stopVoiceInput({ sendLastFrame: false, closeSocket: false });
        }
      };
    } catch (error) {
      console.error('[CoworkPromptInput] Failed to start xunfei asr session:', error);
      setIsVoiceLoading(false);
      setVoiceInputErrorKey('coworkVoiceTokenFetchFailed');
      setVoiceInputErrorDetail(extractErrorMessage(error));
      stopVoiceInput({ sendLastFrame: false, closeSocket: true });
    }
  }, [disabled, isStreaming, stopVoiceInput, value]);

  const handleSubmit = useCallback(async () => {
    if (isVoiceRecordingRef.current) {
      stopVoiceInput();
    }
    if (showFolderSelector && !workingDirectory?.trim()) {
      setShowFolderRequiredWarning(true);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      warningTimerRef.current = setTimeout(() => {
        setShowFolderRequiredWarning(false);
        warningTimerRef.current = null;
      }, 3000);
      return;
    }

    const trimmedValue = value.trim();
    if ((!trimmedValue && attachments.length === 0) || isStreaming || disabled) return;
    setShowFolderRequiredWarning(false);

    // Get active skills prompts and combine them
    const activeSkills = activeSkillIds
      .map(id => skills.find(s => s.id === id))
      .filter((s): s is Skill => s !== undefined);
    const skillPrompt = activeSkills.length > 0
      ? activeSkills.map(buildInlinedSkillPrompt).join('\n\n')
      : undefined;

    // Extract image attachments (with base64 data) for vision-capable models
    const imageAtts: CoworkImageAttachment[] = [];
    for (const attachment of attachments) {
      if (attachment.isImage && attachment.dataUrl) {
        const extracted = extractBase64FromDataUrl(attachment.dataUrl);
        if (extracted) {
          imageAtts.push({
            name: attachment.name,
            mimeType: extracted.mimeType,
            base64Data: extracted.base64Data,
          });
        }
      }
    }

    // Build prompt with ALL attachments that have real file paths (both regular files and images).
    // Image attachments also need their file paths in the prompt so the model knows
    // where the original files are located (e.g., for skills like seedream that need --image <path>).
    // Note: inline/clipboard images have pseudo-paths starting with 'inline:' and are excluded.
    const attachmentLines = attachments
      .filter((a) => !a.path.startsWith('inline:'))
      .map((attachment) => `${i18nService.t('inputFileLabel')}: ${attachment.path}`)
      .join('\n');
    const finalPrompt = trimmedValue
      ? (attachmentLines ? `${trimmedValue}\n\n${attachmentLines}` : trimmedValue)
      : attachmentLines;

    if (imageAtts.length > 0) {
      console.log('[CoworkPromptInput] handleSubmit: passing imageAtts to onSubmit', {
        count: imageAtts.length,
        names: imageAtts.map(a => a.name),
        base64Lengths: imageAtts.map(a => a.base64Data.length),
      });
    }
    const result = await onSubmit(finalPrompt, skillPrompt, imageAtts.length > 0 ? imageAtts : undefined);
    if (result === false) return;
    setValue('');
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    dispatch(clearDraftAttachments(draftKey));
    setImageVisionHint(false);
  }, [value, isStreaming, disabled, onSubmit, activeSkillIds, skills, attachments, showFolderSelector, workingDirectory, dispatch, draftKey, stopVoiceInput]);

  const handleSelectSkill = useCallback((skill: Skill) => {
    dispatch(toggleActiveSkill(skill.id));
  }, [dispatch]);

  const handleManageSkills = useCallback(() => {
    if (onManageSkills) {
      onManageSkills();
    }
  }, [onManageSkills]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
    if (event.key !== 'Enter' || isComposing) return;

    // Use synced state (kept up-to-date via config-updated event) so that
    // changes made in the Settings panel are reflected immediately without
    // requiring a configService read at event time.
    const sendKey = currentSendShortcut;

    let isSendCombo = false;
    switch (sendKey) {
      case 'Enter':
        isSendCombo = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
      case 'Shift+Enter':
        isSendCombo = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
      case 'Ctrl+Enter':
        isSendCombo = isMacPlatform
          ? event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
          : event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
        break;
      case 'Alt+Enter':
        isSendCombo = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        break;
      default:
        // Unknown config value — fall back to bare Enter so the user can always send
        isSendCombo = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        break;
    }

    if (isSendCombo && !isStreaming && !disabled) {
      event.preventDefault();
      handleSubmit();
    } else {
      // Any non-send Enter combo inserts a newline.
      // Shift+Enter inserts newline natively; for other combos use execCommand.
      if (!event.shiftKey) {
        event.preventDefault();
        document.execCommand('insertText', false, '\n');
      }
    }
  };

  const handleStopClick = () => {
    if (onStop) {
      onStop();
    }
  };

  const containerClass = isLarge
    ? 'relative rounded-2xl border border-border bg-surface shadow-card focus-within:shadow-elevated focus-within:ring-1 focus-within:ring-primary/40 focus-within:border-primary'
    : 'relative flex items-end gap-2 p-3 rounded-xl border border-border bg-surface';

  const textareaClass = isLarge
    ? `w-full resize-none bg-transparent px-4 pt-2.5 pb-2 text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/60 focus:outline-none text-[15px] leading-6 min-h-[${minHeight}px] max-h-[${maxHeight}px]`
    : 'flex-1 resize-none bg-transparent text-foreground placeholder:placeholder:text-secondary focus:outline-none text-sm leading-relaxed min-h-[24px] max-h-[200px]';

  const truncatePath = (path: string, maxLength = 30): string => {
    if (!path) return i18nService.t('noFolderSelected');
    return getCompactFolderName(path, maxLength) || i18nService.t('noFolderSelected');
  };

  const handleFolderSelect = (path: string) => {
    if (onWorkingDirectoryChange) {
      onWorkingDirectoryChange(path);
    }
  };

  const effectiveSelectedModel = coworkAgentEngine === 'openclaw' ? agentSelectedModel : globalSelectedModel;
  const modelSupportsImage = !!effectiveSelectedModel?.supportsImage;

  const addAttachment = useCallback((filePath: string, imageInfo?: { isImage: boolean; dataUrl?: string }) => {
    if (!filePath) return;
    dispatch(addDraftAttachment({
      draftKey,
      attachment: {
        path: filePath,
        name: getFileNameFromPath(filePath),
        isImage: imageInfo?.isImage,
        dataUrl: imageInfo?.dataUrl,
      },
    }));
  }, [dispatch, draftKey]);

  const addImageAttachmentFromDataUrl = useCallback((name: string, dataUrl: string) => {
    // Use the dataUrl as the unique key (no file path for inline images)
    const pseudoPath = `inline:${name}:${Date.now()}`;
    dispatch(addDraftAttachment({
      draftKey,
      attachment: {
        path: pseudoPath,
        name,
        isImage: true,
        dataUrl,
      },
    }));
  }, [dispatch, draftKey]);

  const fileToDataUrl = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        resolve(result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const fileToBase64 = useCallback((file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') {
          reject(new Error('Failed to read file'));
          return;
        }
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }, []);

  const getNativeFilePath = useCallback((file: File): string | null => {
    const maybePath = (file as File & { path?: string }).path;
    if (typeof maybePath === 'string' && maybePath.trim()) {
      return maybePath;
    }
    return null;
  }, []);

  const saveInlineFile = useCallback(async (file: File): Promise<string | null> => {
    try {
      const dataBase64 = await fileToBase64(file);
      if (!dataBase64) {
        return null;
      }
      const result = await window.electron.dialog.saveInlineFile({
        dataBase64,
        fileName: file.name,
        mimeType: file.type,
        cwd: workingDirectory,
      });
      if (result.success && result.path) {
        return result.path;
      }
      return null;
    } catch (error) {
      console.error('Failed to save inline file:', error);
      return null;
    }
  }, [fileToBase64, workingDirectory]);

  const handleIncomingFiles = useCallback(async (fileList: FileList | File[]) => {
    if (disabled || isStreaming) return;
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;

    let hasImageWithoutVision = false;
    for (const file of files) {
      const nativePath = getNativeFilePath(file);

      // Check if this is an image file and model supports images
      const fileIsImage = nativePath
        ? isImagePath(nativePath)
        : isImageMimeType(file.type);

      if (fileIsImage) {
        if (modelSupportsImage) {
          // For images on vision-capable models, read as data URL
          if (nativePath) {
            try {
              const result = await window.electron.dialog.readFileAsDataUrl(nativePath);
              if (result.success && result.dataUrl) {
                addAttachment(nativePath, { isImage: true, dataUrl: result.dataUrl });
                continue;
              }
            } catch (error) {
              console.error('Failed to read image as data URL:', error);
            }
            // Fallback: add as regular file attachment
            addAttachment(nativePath);
          } else {
            // No native path (clipboard/drag from browser):
            // 1. Read as dataUrl for preview + base64 vision
            // 2. Save to disk so the agent can access the file in later turns
            let dataUrl: string | null = null;
            try {
              dataUrl = await fileToDataUrl(file);
            } catch (error) {
              console.error('Failed to read clipboard image as data URL:', error);
            }

            const stagedPath = await saveInlineFile(file);

            if (stagedPath) {
              addAttachment(stagedPath, {
                isImage: true,
                dataUrl: dataUrl ?? undefined,
              });
            } else if (dataUrl) {
              console.warn('Clipboard image saved only in memory (disk save failed)');
              addImageAttachmentFromDataUrl(file.name, dataUrl);
            } else {
              console.error('Failed to process clipboard image: both dataUrl and disk save failed');
            }
          }
          continue;
        }
        // Model doesn't support image input — add as file path and show hint
        hasImageWithoutVision = true;
      }

      // Non-image file or model doesn't support images: use original flow
      if (nativePath) {
        addAttachment(nativePath);
        continue;
      }

      const stagedPath = await saveInlineFile(file);
      if (stagedPath) {
        addAttachment(stagedPath);
      }
    }
    if (hasImageWithoutVision) {
      setImageVisionHint(true);
    }
  }, [addAttachment, addImageAttachmentFromDataUrl, disabled, fileToDataUrl, getNativeFilePath, isStreaming, modelSupportsImage, saveInlineFile]);

  const handleAddFile = useCallback(async () => {
    if (isAddingFile || disabled || isStreaming) return;
    setIsAddingFile(true);
    try {
      const result = await window.electron.dialog.selectFiles({
        title: i18nService.t('coworkAddFile'),
      });
      if (!result.success || result.paths.length === 0) return;
      let hasImageWithoutVision = false;
      for (const filePath of result.paths) {
        if (isImagePath(filePath)) {
          if (modelSupportsImage) {
            try {
              const readResult = await window.electron.dialog.readFileAsDataUrl(filePath);
              if (readResult.success && readResult.dataUrl) {
                addAttachment(filePath, { isImage: true, dataUrl: readResult.dataUrl });
                continue;
              }
            } catch (error) {
              console.error('Failed to read image as data URL:', error);

            }
          } else {
            hasImageWithoutVision = true;
          }
        }
        addAttachment(filePath);
      }
      if (hasImageWithoutVision) {
        setImageVisionHint(true);

      }
    } catch (error) {
      console.error('Failed to select file:', error);
    } finally {
      setIsAddingFile(false);
    }
  }, [addAttachment, isAddingFile, disabled, isStreaming, modelSupportsImage]);

  const handleRemoveAttachment = useCallback((path: string) => {
    dispatch(setDraftAttachments({
      draftKey,
      attachments: attachments.filter((attachment) => attachment.path !== path),
    }));
  }, [attachments, dispatch, draftKey]);

  const hasFileTransfer = (dataTransfer: DataTransfer | null): boolean => {
    if (!dataTransfer) return false;
    if (dataTransfer.files.length > 0) return true;
    return Array.from(dataTransfer.types).includes('Files');
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    if (!disabled && !isStreaming) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled || isStreaming ? 'none' : 'copy';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (disabled || isStreaming) return;
    void handleIncomingFiles(event.dataTransfer.files);
  };

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || isStreaming) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void handleIncomingFiles(files);
  }, [disabled, handleIncomingFiles, isStreaming]);

  const canSubmit = !disabled && !agentModelIsInvalid && (!!value.trim() || attachments.length > 0);
  const enhancedContainerClass = isDraggingFiles
    ? `${containerClass} ring-2 ring-primary/50 border-primary/60`
    : containerClass;

  const [showSendShortcutMenu, setShowSendShortcutMenu] = useState(false);
  const sendShortcutMenuRef = useRef<HTMLDivElement>(null);
  const sendShortcutBtnRef = useRef<HTMLButtonElement>(null);
  const [currentSendShortcut, setCurrentSendShortcut] = useState(
    () => configService.getConfig().shortcuts?.sendMessage ?? 'Enter'
  );

  // Sync when config is updated elsewhere (e.g. Settings panel)
  useEffect(() => {
    const syncFromConfig = () => {
      const latest = configService.getConfig().shortcuts?.sendMessage ?? 'Enter';
      setCurrentSendShortcut(latest);
    };
    window.addEventListener('config-updated', syncFromConfig);
    return () => window.removeEventListener('config-updated', syncFromConfig);
  }, []);
  useEffect(() => {
    if (!showSendShortcutMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        sendShortcutMenuRef.current && !sendShortcutMenuRef.current.contains(e.target as Node) &&
        sendShortcutBtnRef.current && !sendShortcutBtnRef.current.contains(e.target as Node)
      ) {
        setShowSendShortcutMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSendShortcutMenu]);

  const handleSendShortcutChange = async (value: string) => {
    const config = configService.getConfig();
    await configService.updateConfig({
      shortcuts: { ...(config.shortcuts ?? defaultConfig.shortcuts), sendMessage: value } as NonNullable<typeof config.shortcuts>,
    });
    setCurrentSendShortcut(value);
    setShowSendShortcutMenu(false);
  };

  const sendShortcutDropdown = (
    <div
      ref={sendShortcutMenuRef}
      className="absolute bottom-full mb-1 right-0 z-50 min-w-[160px] rounded-xl border border-border bg-surface shadow-elevated py-1"
    >
      {SEND_SHORTCUT_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => handleSendShortcutChange(option.value)}
          className="flex items-center justify-between w-full px-3 py-1.5 text-sm text-foreground hover:bg-surface-raised transition-colors"
        >
          <span>{isMacPlatform ? option.labelMac : option.label}</span>
          {currentSendShortcut === option.value && (
            <CheckIcon className="h-4 w-4 text-primary" />
          )}
        </button>
      ))}
    </div>
  );

  return (
    <div className="relative">
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {attachments.map((attachment) => (
            <AttachmentCard
              key={attachment.path}
              attachment={attachment}
              onRemove={handleRemoveAttachment}
            />
          ))}
        </div>
      )}
      {imageVisionHint && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400">
          <ExclamationTriangleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
          <span>
            {i18nService.t('imageVisionHint')}
          </span>
          <button
            type="button"
            onClick={() => setImageVisionHint(false)}
            className="ml-auto flex-shrink-0 rounded-full p-0.5 hover:bg-amber-200/50 dark:hover:bg-amber-800/50"
          >
            <XMarkIcon className="h-3 w-3" />
          </button>
        </div>
      )}
      {voiceInputErrorKey && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 px-2.5 py-1.5 text-xs text-red-700 dark:text-red-400">
          <ExclamationTriangleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div>{i18nService.t(voiceInputErrorKey)}</div>
            {voiceInputErrorDetail && (
              <div className="mt-1 break-all opacity-90">{voiceInputErrorDetail}</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setVoiceInputErrorKey(null);
              setVoiceInputErrorDetail('');
            }}
            className="ml-auto flex-shrink-0 rounded-full p-0.5 hover:bg-red-200/50 dark:hover:bg-red-800/50"
          >
            <XMarkIcon className="h-3 w-3" />
          </button>
        </div>
      )}
      <div
        className={enhancedContainerClass}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-primary/10 text-xs font-medium text-primary">
            {i18nService.t('coworkDropFileHint')}
          </div>
        )}
        {isLarge ? (
          <>
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={placeholder}
              disabled={disabled}
              rows={isLarge ? 2 : 1}
              className={textareaClass}
              style={{ minHeight: `${minHeight}px` }}
            />
            <div className="flex items-center justify-between px-4 pb-2 pt-1.5">
              <div className="flex items-center gap-2 relative">
                {showFolderSelector && (
                  <>
                      <div className="flex items-center">
                        <button
                          ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                          type="button"
                          onClick={() => setShowFolderMenu(!showFolderMenu)}
                          className={`flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-lg text-sm transition-colors ${
                            showFolderRequiredWarning
                              ? 'ring-1 ring-warning text-warning animate-shake'
                              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                          }`}
                        >
                          <FolderIcon className="h-4 w-4 flex-shrink-0" />
                          <span className="max-w-[150px] truncate text-xs">
                            {truncatePath(workingDirectory)}
                          </span>
                          {workingDirectory && (
                            <span
                              role="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleFolderSelect('');
                              }}
                              className="flex-shrink-0 ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                            >
                              <XMarkIcon className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      </div>
                    <FolderSelectorPopover
                      isOpen={showFolderMenu}
                      onClose={() => setShowFolderMenu(false)}
                      onSelectFolder={handleFolderSelect}
                      anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                    />
                    {showFolderRequiredWarning && (
                      <div className="absolute left-0 top-full mt-1 px-2 py-1 rounded-md bg-surface-raised text-warning text-xs whitespace-nowrap animate-fade-in-up shadow-subtle z-10">
                        {i18nService.t('coworkSelectFolderFirst')}
                      </div>
                    )}
                  </>
                )}
                {showModelSelector && !remoteManaged && (
                  <div className="flex flex-col items-start gap-1">
                    <ModelSelector
                      dropdownDirection="up"
                      value={coworkAgentEngine === 'openclaw' ? agentSelectedModel : null}
                      onChange={coworkAgentEngine === 'openclaw'
                        ? async (nextModel) => {
                            if (!currentAgent || !nextModel) return;
                            await agentService.updateAgent(currentAgent.id, { model: toOpenClawModelRef(nextModel) });
                          }
                        : undefined}
                    />
                    {coworkAgentEngine === 'openclaw' && agentModelIsInvalid && (
                      <span className="max-w-60 text-[11px] leading-4 text-red-500">
                        {i18nService.t('agentModelInvalidHint')}
                      </span>
                    )}
                  </div>
                )}
                {!remoteManaged && (
                  <button
                    type="button"
                    onClick={handleAddFile}
                    className="flex items-center justify-center p-1.5 rounded-lg text-sm text-secondary hover:bg-surface-raised hover:text-foreground transition-colors"
                    title={i18nService.t('coworkAddFile')}
                    aria-label={i18nService.t('coworkAddFile')}
                    disabled={disabled || isStreaming || isAddingFile}
                  >
                    <PaperClipIcon className="h-4 w-4" />
                  </button>
                )}
                {!remoteManaged && (
                  <>
                    <SkillsButton
                      onSelectSkill={handleSelectSkill}
                      onManageSkills={handleManageSkills}
                    />
                    <ActiveSkillBadge />
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={handleStopClick}
                    className="p-1 rounded-[8px] bg-red-500 hover:bg-red-600 text-white transition-all shadow-subtle hover:shadow-card active:scale-95"
                    aria-label="Stop"
                  >
                    <StopIcon className="h-6 w-6" />
                  </button>
                ) : (
                  <div className="relative flex items-center">
                    <button
                      type="button"
                      onClick={handleVoiceInputToggle}
                      disabled={disabled || isStreaming || isVoiceLoading}
                      className={`mr-2 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs transition-colors ${
                        isVoiceRecording || isVoiceLoading
                          ? 'bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25'
                          : 'bg-surface-raised text-secondary hover:text-foreground hover:bg-surface-raised/80'
                      } disabled:opacity-50 disabled:cursor-not-allowed min-w-[32px]`}
                      title={isVoiceRecording ? i18nService.t('coworkVoiceStop') : i18nService.t('coworkVoiceStart')}
                      aria-label={isVoiceRecording ? i18nService.t('coworkVoiceStop') : i18nService.t('coworkVoiceStart')}
                    >
                      {isVoiceRecording ? (
                        <StopIcon className="h-4 w-4" />
                      ) : isVoiceLoading ? (
                        <span>...</span>
                      ) : (
                        <MicrophoneIcon className="h-4 w-4" />
                      )}
                    </button>
                    <div className={`flex items-stretch rounded-xl shadow-subtle hover:shadow-card ${!canSubmit ? 'opacity-50' : ''}`}>
                      <button
                        type="button"
                        onClick={handleSubmit}
                        disabled={!canSubmit}
                        className="p-1.5 rounded-l bg-primary hover:bg-primary-hover text-white transition-all active:scale-95 disabled:cursor-not-allowed"
                        aria-label="Send"
                        title={currentSendShortcut !== 'Enter' ? getSendShortcutLabel(currentSendShortcut) : undefined}
                      >
                        <PaperAirplaneIcon className="h-5 w-5" />
                      </button>
                      <button
                        ref={sendShortcutBtnRef}
                        type="button"
                        onClick={() => setShowSendShortcutMenu(!showSendShortcutMenu)}
                        className="px-1 flex items-center rounded-r bg-primary hover:bg-primary-hover text-white transition-all active:scale-95 border-l border-white/20"
                        aria-label="Change send shortcut"
                      >
                        <ChevronDownIcon className="h-3 w-3" />
                      </button>
                    </div>
                    {showSendShortcutMenu && sendShortcutDropdown}
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={placeholder}
              disabled={disabled}
              rows={1}
              className={textareaClass}
            />

            {!remoteManaged && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleAddFile}
                  className="flex-shrink-0 p-1.5 rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground transition-colors"
                  title={i18nService.t('coworkAddFile')}
                  aria-label={i18nService.t('coworkAddFile')}
                  disabled={disabled || isStreaming || isAddingFile}
                >
                  <PaperClipIcon className="h-4 w-4" />
                </button>
              </div>
            )}

            {isStreaming ? (
              <button
                type="button"
                onClick={handleStopClick}
                className="flex-shrink-0 p-2 rounded-lg bg-red-500 hover:bg-red-600 text-white transition-all shadow-subtle hover:shadow-card active:scale-95"
                aria-label="Stop"
              >
                <StopIcon className="h-4 w-4" />
              </button>
            ) : (
              <div className="relative flex-shrink-0">
                <div className={`flex items-stretch rounded-lg shadow-subtle hover:shadow-card ${!canSubmit ? 'opacity-50' : ''}`}>
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSubmit}
                    className="p-2 rounded-l-lg bg-primary hover:bg-primary-hover text-white transition-all active:scale-95 disabled:cursor-not-allowed"
                    aria-label="Send"
                    title={currentSendShortcut !== 'Enter' ? getSendShortcutLabel(currentSendShortcut) : undefined}
                  >
                    <PaperAirplaneIcon className="h-4 w-4" />
                  </button>
                  <button
                    ref={sendShortcutBtnRef}
                    type="button"
                    onClick={() => setShowSendShortcutMenu(!showSendShortcutMenu)}
                    className="px-1 flex items-center rounded-r-lg bg-primary hover:bg-primary-hover text-white transition-all active:scale-95 border-l border-white/20"
                    aria-label="Change send shortcut"
                  >
                    <ChevronDownIcon className="h-3 w-3" />
                  </button>
                </div>
                {showSendShortcutMenu && sendShortcutDropdown}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
  }
);

CoworkPromptInput.displayName = 'CoworkPromptInput';

export default CoworkPromptInput;
