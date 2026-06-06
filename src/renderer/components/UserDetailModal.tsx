/**
 * UserDetailModal 组件 - 用户详情弹窗
 * 
 * 显示用户的详细信息，包括头像、昵称、手机号、邮箱等
 * 
 * @component
 * @param {object} props - 组件属性
 * @param {boolean} props.show - 是否显示弹窗
 * @param {function} props.onClose - 关闭弹窗的回调函数
 * @param {object} props.user - 用户信息对象
 */

import React from 'react';
import { useDispatch } from 'react-redux';
import Cropper, { Area } from 'react-easy-crop';
import toast from 'react-hot-toast';
import { i18nService } from '../services/i18n';
import { waoApi } from '../api';
import { ApiRequestError } from '../api/client';
import { updateUserProfile } from '../store/slices/authSlice';
import Refresh from './icons/Refresh';

interface UserDetailModalProps {
  show: boolean;
  onClose: () => void;
  user: {
    nickname?: string;
    phone?: string;
    email?: string;
    avatarUrl?: string;
  };
}

const DEFAULT_AVATAR_URL = 'https://watestar.oss-cn-hangzhou.aliyuncs.com/w/default_avatar.png';

const readFileAsDataURL = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
};

const createImage = (url: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load image'));
    image.src = url;
  });
};

const getCroppedBlob = async (imageSrc: string, cropPixels: Area): Promise<Blob> => {
  const image = await createImage(imageSrc);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cropPixels.width));
  canvas.height = Math.max(1, Math.round(cropPixels.height));

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas is not supported');
  }

  context.drawImage(
    image,
    cropPixels.x,
    cropPixels.y,
    cropPixels.width,
    cropPixels.height,
    0,
    0,
    canvas.width,
    canvas.height
  );

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to export cropped image'));
        return;
      }
      resolve(blob);
    }, 'image/jpeg', 0.92);
  });
};

const pickUploadedImageUrl = (response: unknown): string => {
  if (!response || typeof response !== 'object') return '';
  const data = (response as { data?: unknown }).data;
  if (typeof data === 'string') return data;
  if (!data || typeof data !== 'object') return '';
  const record = data as Record<string, unknown>;
  const value = record.url ?? record.image_url ?? record.imageUrl ?? record.path;
  return typeof value === 'string' ? value : '';
};

const pickApiMessage = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  const value = record.message ?? record.msg ?? record.error;
  return typeof value === 'string' ? value.trim() : '';
};

const getRequestErrorMessage = (error: unknown): string => {
  if (error instanceof ApiRequestError) {
    const response = error.response;
    const apiMessage = pickApiMessage(response);
    if (apiMessage) {
      return apiMessage;
    }
    if (typeof error.message === 'string' && error.message.trim()) {
      return error.message.trim();
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return '';
};

const UserDetailModal: React.FC<UserDetailModalProps> = ({ show, onClose, user }) => {
  // 当前正在编辑的字段
  const [editingField, setEditingField] = React.useState<null | 'nickname' | 'phone' | 'email'>(null);
  // 加载状态
  const [isLoading, setIsLoading] = React.useState(false);
  // Redux dispatch
  const dispatch = useDispatch();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [selectedImageSrc, setSelectedImageSrc] = React.useState('');
  const [showAvatarCropper, setShowAvatarCropper] = React.useState(false);
  const [crop, setCrop] = React.useState({ x: 0, y: 0 });
  const [zoom, setZoom] = React.useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = React.useState<Area | null>(null);
  const [isUploadingAvatar, setIsUploadingAvatar] = React.useState(false);

  const [detailUser, setDetailUser] = React.useState(() => ({
    nickname: user?.nickname || '',
    phone: user?.phone || '',
    email: user?.email || '',
    avatarUrl: user?.avatarUrl || '',
  }));

  const [formData, setFormData] = React.useState(() => ({
    nickname: user?.nickname || '',
    phone: user?.phone || '',
    email: user?.email || '',
  }));

  React.useEffect(() => {
    setDetailUser({
      nickname: user?.nickname || '',
      phone: user?.phone || '',
      email: user?.email || '',
      avatarUrl: user?.avatarUrl || '',
    });

    setFormData({
      nickname: user?.nickname || '',
      phone: user?.phone || '',
      email: user?.email || '',
    });
  }, [user?.nickname, user?.phone, user?.email, user?.avatarUrl]);

  const phoneSuffix = detailUser?.phone ? detailUser.phone.slice(-4) : '';

  /**
   * 获取用户信息
   */
  const fetchUserDetail = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await waoApi.getUserDetail();
      if (response?.code === 200 && response.data) {
        const data = response.data as {
          nickname?: string;
          phone?: string;
          email?: string;
          avatar_url?: string;
          avatar?: string;
        };
        setDetailUser({
          nickname: (data.nickname ?? '') as string,
          phone: (data.phone ?? '') as string,
          email: (data.email ?? '') as string,
          avatarUrl: ((data.avatar_url ?? data.avatar) ?? '') as string,
        });
        setFormData({
          nickname: (data.nickname ?? '') as string,
          phone: (data.phone ?? '') as string,
          email: (data.email ?? '') as string,
        });
      }
    } catch (error) {
      console.error('获取用户信息失败:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // 弹窗显示时获取用户信息
  React.useEffect(() => {
    if (show) {
      fetchUserDetail();
    }
  }, [show, fetchUserDetail]);

  /**
   * 处理遮罩层点击
   */
  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  /**
   * 开始编辑字段
   */
  const handleStartEdit = (field: 'nickname' | 'phone' | 'email') => {
    setFormData(prev => ({ ...prev, [field]: detailUser[field] }));
    setEditingField(field);
  };

  /**
   * 保存字段编辑
   */
  const handleSaveEdit = async (field: 'nickname' | 'phone' | 'email') => {
    // 检查内容是否变化
    if (detailUser[field] === formData[field]) {
      setEditingField(null);
      return;
    }

    // 内容有变化，提交更新
    try {
      const response = await waoApi.updateUser({ [field]: formData[field] });
      if (response?.code === 200) {
        // 更新成功，更新本地状态
        setDetailUser(prev => ({ ...prev, [field]: formData[field] }));
        // 同步更新 Redux store
        dispatch(updateUserProfile({ [field]: formData[field] }));
      } else {
        console.error('更新用户信息失败:', response?.message || '未知错误');
      }
    } catch (error) {
      console.error('更新用户信息失败:', error);
    } finally {
      setEditingField(null);
    }
  };

  /**
   * 取消编辑
   */
  const handleCancelEdit = () => {
    setEditingField(null);
  };

  /**
   * 处理表单输入变化
   */
  const handleInputChange = (field: 'nickname' | 'phone' | 'email', value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  /**
   * 处理输入框回车事件
   */
  const handleInputKeyDown = (e: React.KeyboardEvent, field: 'nickname' | 'phone' | 'email') => {
    if (e.key === 'Enter') {
      handleSaveEdit(field);
    } else if (e.key === 'Escape') {
      handleCancelEdit();
    }
  };

  const handleAvatarClick = () => {
    if (isUploadingAvatar) return;
    fileInputRef.current?.click();
  };

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const src = await readFileAsDataURL(file);
      if (!src) {
        throw new Error('Empty image data');
      }
      setSelectedImageSrc(src);
      setCrop({ x: 0, y: 0 });
      setZoom(1);
      setCroppedAreaPixels(null);
      setShowAvatarCropper(true);
    } catch (error) {
      console.error('读取头像文件失败:', error);
      toast.error(i18nService.t('avatarReadFailed'));
    }
  };

  const handleCropComplete = React.useCallback((_: Area, croppedPixels: Area) => {
    setCroppedAreaPixels(croppedPixels);
  }, []);

  const handleCancelAvatarCrop = () => {
    if (isUploadingAvatar) return;
    setShowAvatarCropper(false);
    setSelectedImageSrc('');
    setCroppedAreaPixels(null);
  };

  const handleUploadAvatar = async () => {
    if (!selectedImageSrc || !croppedAreaPixels || isUploadingAvatar) return;
    setIsUploadingAvatar(true);
    try {
      const croppedBlob = await getCroppedBlob(selectedImageSrc, croppedAreaPixels);
      const file = new File([croppedBlob], `avatar_${Date.now()}.jpg`, { type: 'image/jpeg' });
      const formData = new FormData();
      formData.append('file', file);
      formData.append('image', file);

      const uploadResponse = await waoApi.uploadImage(formData);
      if (uploadResponse?.code !== 200) {
        throw new Error(pickApiMessage(uploadResponse) || 'Upload failed');
      }

      const avatarUrl = pickUploadedImageUrl(uploadResponse);
      if (!avatarUrl) {
        throw new Error('No avatar URL returned');
      }

      const updateResponse = await waoApi.updateUser({ avatar: avatarUrl, avatarUrl });
      if (updateResponse?.code !== 200) {
        throw new Error(pickApiMessage(updateResponse) || 'Update user failed');
      }

      setDetailUser((prev) => ({ ...prev, avatarUrl }));
      dispatch(updateUserProfile({ avatarUrl }));
      toast.success(i18nService.t('avatarUploadSuccess'));
      setShowAvatarCropper(false);
      setSelectedImageSrc('');
      setCroppedAreaPixels(null);
    } catch (error) {
      console.error('上传头像失败:', error);
      const apiMessage = getRequestErrorMessage(error);
      toast.dismiss();
      toast.error(apiMessage || i18nService.t('avatarUploadFailed'));
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  if (!show) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2"
      onClick={handleOverlayClick}
    >
      {/* 遮罩层 */}
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />

      {/* 弹窗内容 */}
      <div className="relative w-full max-w-sm bg-surface rounded-2xl shadow-popover border border-border overflow-hidden animate-modal-enter">
        {/** 在右上角显示关闭按钮 */}
        <div className="flex justify-between">
          <button
            onClick={fetchUserDetail}
            type="button"
            aria-label={i18nService.t('refresh')}
            className="absolute top-4 left-4 p-1.5 rounded-lg text-sm text-foreground hover:text-foreground/80 hover:bg-black/50 transition-colors z-10"
          >
            <span className="sr-only">{i18nService.t('refresh')}</span>
            <Refresh className="h-4 w-4" />
          </button>
          <button
            onClick={onClose}
            type="button"
            aria-label={i18nService.t('close')}
            className="absolute top-4 right-4 p-1.5 rounded-lg text-sm text-foreground hover:text-foreground/80 hover:bg-black/50 transition-colors z-10"
          >
            <span className="sr-only">{i18nService.t('close')}</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-secondary shrink-0"
            >
              <path d="M6 18L18 6M18 18L6 6" />
            </svg>
          </button>
        </div>
        {isLoading ? (
          /* 加载状态 */
          <div className="h-64 flex items-center justify-center">
            <div className="w-8 h-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
          </div>
        ) : (
          <>
            {/* 头部背景 */}
            <div className="h-24 bg-gradient-to-br from-primary/20 to-primary/5" />

            {/* 头像区域 */}
            <div className="relative -mt-12 px-6 pb-6">
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={handleAvatarClick}
                  disabled={isUploadingAvatar}
                  className="relative group rounded-full focus:outline-none focus:ring-2 focus:ring-primary/60 disabled:cursor-not-allowed"
                  aria-label={i18nService.t('avatarUpload')}
                >
                  <img
                    src={detailUser?.avatarUrl || DEFAULT_AVATAR_URL}
                    alt=""
                    className="w-24 h-24 rounded-full border-4 border-surface shadow-lg object-cover"
                  />
                  <span className="absolute inset-0 rounded-full bg-black/40 text-white text-xs opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    {isUploadingAvatar ? i18nService.t('avatarUploading') : i18nService.t('avatarUpload')}
                  </span>
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAvatarFileChange}
              />
            </div>

            {/* 详细信息 */}
            <div className="px-6 pb-6 space-y-4">
              {/* 昵称 */}
              <div
                className={`flex items-center gap-3 p-3 rounded-xl bg-surface-raised cursor-pointer transition-colors ${editingField === 'nickname' ? '' : 'hover:bg-surface-raised/80'
                  }`}
                onClick={() => editingField !== 'nickname' && handleStartEdit('nickname')}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-secondary shrink-0"
                >
                  <circle cx="12" cy="8" r="5" />
                  <path d="M20 21a8 8 0 0 0-16 0" />
                </svg>
                <div className="flex-1">
                  <div className="text-xs text-secondary">{i18nService.t('nickname')}</div>
                  {editingField === 'nickname' ? (
                    <input
                      type="text"
                      value={formData.nickname}
                      onChange={(e) => handleInputChange('nickname', e.target.value)}
                      onBlur={() => handleSaveEdit('nickname')}
                      onKeyDown={(e) => handleInputKeyDown(e, 'nickname')}
                      className="w-full text-sm font-medium text-foreground bg-transparent border-b border-primary focus:outline-none py-1"
                      placeholder={i18nService.t('enterNickname')}
                      autoFocus
                    />
                  ) : (
                    <div className="text-sm font-medium text-foreground">
                      {detailUser?.nickname || i18nService.t('unknownUser')}
                    </div>
                  )}
                </div>
              </div>

              {/* 手机号 */}
              <div
                className={`flex items-center gap-3 p-3 rounded-xl bg-surface-raised cursor-pointer transition-colors ${editingField === 'phone' ? '' : 'hover:bg-surface-raised/80'
                  }`}
                onClick={() => editingField !== 'phone' && handleStartEdit('phone')}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-secondary shrink-0"
                >
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                </svg>
                <div className="flex-1">
                  <div className="text-xs text-secondary">{i18nService.t('phone')}</div>
                  {editingField === 'phone' ? (
                    <input
                      type="tel"
                      value={formData.phone}
                      onChange={(e) => handleInputChange('phone', e.target.value)}
                      onBlur={() => handleSaveEdit('phone')}
                      onKeyDown={(e) => handleInputKeyDown(e, 'phone')}
                      className="w-full text-sm font-medium text-foreground bg-transparent border-b border-primary focus:outline-none py-1"
                      placeholder={i18nService.t('enterPhone')}
                      autoFocus
                    />
                  ) : (
                    <div className="text-sm font-medium text-foreground">
                      {phoneSuffix ? `****${phoneSuffix}` : i18nService.t('notSet')}
                    </div>
                  )}
                </div>
              </div>

              {/* 邮箱 */}
              <div
                className={`flex items-center gap-3 p-3 rounded-xl bg-surface-raised cursor-pointer transition-colors ${editingField === 'email' ? '' : 'hover:bg-surface-raised/80'
                  }`}
                onClick={() => editingField !== 'email' && handleStartEdit('email')}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-secondary shrink-0"
                >
                  <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                  <polyline points="22,6 12,13 2,6" />
                </svg>
                <div className="flex-1">
                  <div className="text-xs text-secondary">{i18nService.t('email')}</div>
                  {editingField === 'email' ? (
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => handleInputChange('email', e.target.value)}
                      onBlur={() => handleSaveEdit('email')}
                      onKeyDown={(e) => handleInputKeyDown(e, 'email')}
                      className="w-full text-sm font-medium text-foreground bg-transparent border-b border-primary focus:outline-none py-1"
                      placeholder={i18nService.t('enterEmail')}
                      autoFocus
                    />
                  ) : (
                    <div className="text-sm font-medium text-foreground">
                      {detailUser?.email || i18nService.t('notSet')}
                    </div>
                  )}
                </div>
              </div>

            </div>

          </>
        )}
      </div>

      {showAvatarCropper && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" />
          <div className="relative w-full max-w-md rounded-xl bg-surface border border-border shadow-popover overflow-hidden">
            <div className="px-4 py-3 border-b border-border">
              <div className="text-sm font-medium text-foreground">{i18nService.t('avatarCropTitle')}</div>
              <div className="text-xs text-secondary mt-1">{i18nService.t('avatarCropHint')}</div>
            </div>
            <div className="relative h-72 bg-black">
              <Cropper
                image={selectedImageSrc}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="rect"
                showGrid={false}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={handleCropComplete}
              />
            </div>
            <div className="px-4 py-3 border-t border-border">
              <label className="block text-xs text-secondary mb-2">{i18nService.t('avatarCropZoom')}</label>
              <input
                type="range"
                min={1}
                max={3}
                step={0.01}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full"
              />
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCancelAvatarCrop}
                  disabled={isUploadingAvatar}
                  className="px-3 py-1.5 rounded-lg text-sm text-secondary hover:bg-surface-raised transition-colors disabled:opacity-50"
                >
                  {i18nService.t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleUploadAvatar}
                  disabled={isUploadingAvatar}
                  className="px-3 py-1.5 rounded-lg text-sm text-white bg-primary hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {isUploadingAvatar ? i18nService.t('avatarUploading') : i18nService.t('save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default UserDetailModal;
