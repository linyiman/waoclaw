import { ApiHttpMethod, WaoApiPath } from './constants';
import { waoApiClient } from './client';

export interface WaoTunnelListRequest {
  [key: string]: unknown;
}

export interface WaoTunnelListResponse {
  [key: string]: unknown;
}

export interface WaoVipChannelItem {
  api_key?: string;
  client_id?: string;
  model?: string;
  name?: string;
  path?: string;
  url?: string;
  [key: string]: unknown;
}

export interface WaoVipChannelResponse {
  code?: number;
  message?: string;
  data?: WaoVipChannelItem[];
  [key: string]: unknown;
}

export interface WaoUserAccessKeyResponse {
  code?: number;
  message?: string;
  data?: {
    access_key?: string;
    assets_key?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface WaoGroupListsRequest {
  [key: string]: unknown;
}

export interface WaoGroupListsResponse {
  code?: number;
  message?: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface WaoUserDetailResponse {
  code?: number;
  message?: string;
  data?: {
    id?: number | string;
    userId?: number | string;
    user_id?: number | string;
    username?: string;
    nickname?: string;
    avatar?: string;
    avatarUrl?: string;
    avatar_url?: string;
    email?: string;
    phone?: string;
    [key: string]: unknown;
  } | Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface WaoUserUpdateRequest {
  nickname?: string;
  phone?: string;
  email?: string;
  [key: string]: unknown;
}

export interface WaoUserUpdateResponse {
  code?: number;
  message?: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface WaoAuthQrcodeResponse {
  code?: number;
  message?: string;
  data?: {
    qrcode?: string;
    qrCode?: string;
    qr_code?: string;
    image?: string;
    imageUrl?: string;
    [key: string]: unknown;
  } | string;
  [key: string]: unknown;
}

export interface WaoAuthQrcodeQueryRequest {
  key: string;
}

export interface WaoAuthQrcodeQueryResponse {
  code?: number;
  message?: string;
  data?: {
    message?: string;
    [key: string]: unknown;
  };
  time?: string;
  [key: string]: unknown;
}

export interface WaoUploadImageResponse {
  code?: number;
  message?: string;
  data?: {
    url?: string;
    image_url?: string;
    imageUrl?: string;
    path?: string;
    [key: string]: unknown;
  } | string;
  [key: string]: unknown;
}

export interface WaoXunfeiAsrAuthTokenResponse {
  code?: number;
  message?: string;
  data?: {
    token?: string;
    appid?: string;
    [key: string]: unknown;
  } | string | Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface WaoXunfeiAsrAuthTokenRequest {
  [key: string]: unknown;
}

export type QrcodePollingCallback = (response: WaoAuthQrcodeQueryResponse) => boolean | void;

export const waoApi = {
  getTunnelList(payload: WaoTunnelListRequest = {}, bearerToken?: string) {
    return waoApiClient.request<WaoTunnelListResponse, WaoTunnelListRequest>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.TunnelList,
      body: payload,
      bearerToken,
      includeBearer: true,
    });
  },

  getNodeVipChannel(bearerToken?: string) {
    return waoApiClient.request<WaoVipChannelResponse>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.NodeVipChannel,
      bearerToken,
      includeBearer: true,
    });
  },

  getUserAccessKey(bearerToken?: string) {
    return waoApiClient.request<WaoUserAccessKeyResponse>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.UserAccessKey,
      bearerToken,
      includeBearer: true,
    });
  },

  getUserDetail(bearerToken?: string) {
    return waoApiClient.request<WaoUserDetailResponse>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.UserDetail,
      bearerToken,
      includeBearer: true,
    });
  },

  updateUser(payload: WaoUserUpdateRequest, bearerToken?: string) {
    return waoApiClient.request<WaoUserUpdateResponse, WaoUserUpdateRequest>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.UserUpdate,
      body: payload,
      bearerToken,
      includeBearer: true,
    });
  },

  uploadImage(formData: FormData, bearerToken?: string) {
    return waoApiClient.requestFormData<WaoUploadImageResponse>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.UploadImage,
      formData,
      bearerToken,
      includeBearer: true,
    });
  },

  getGroupLists(payload: WaoGroupListsRequest = {}, bearerToken?: string) {
    return waoApiClient.request<WaoGroupListsResponse, WaoGroupListsRequest>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.GroupLists,
      body: payload,
      bearerToken,
      includeBearer: true,
    });
  },
  getAuthQrcode() {
    return waoApiClient.request<WaoAuthQrcodeResponse>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.AuthQrcode,
      includeBearer: false,
    });
  },

  getAuthQrcodeQuery(payload: WaoAuthQrcodeQueryRequest, bearerToken?: string) {
    return waoApiClient.request<WaoAuthQrcodeQueryResponse, WaoAuthQrcodeQueryRequest>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.AuthQrcodeQuery,
      body: payload,
      bearerToken,
      includeBearer: true,
    });
  },

  getXunfeiAsrAuthToken(payload: WaoXunfeiAsrAuthTokenRequest = {}, bearerToken?: string) {
    return waoApiClient.request<WaoXunfeiAsrAuthTokenResponse, WaoXunfeiAsrAuthTokenRequest>({
      method: ApiHttpMethod.Post,
      path: WaoApiPath.XunfeiAsrAuthToken,
      body: payload,
      bearerToken,
      includeBearer: true,
    });
  },

  startQrcodePolling(
    key: string,
    callback: QrcodePollingCallback,
    bearerToken?: string,
    interval: number = 1500
  ): () => void {
    const abortController = new AbortController();

    const poll = async () => {
      if (abortController.signal.aborted) return;

      try {
        const response = await this.getAuthQrcodeQuery({ key }, bearerToken);
        const shouldStop = callback(response);
        if (shouldStop) return;
      } catch (error) {
        console.error('Qrcode polling error:', error);
      }

      if (!abortController.signal.aborted) {
        setTimeout(poll, interval);
      }
    };

    poll();

    return () => {
      abortController.abort();
    };
  },

  //创建一个隧道CreateTunnel
};
