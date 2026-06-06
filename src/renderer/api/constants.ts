export const ApiHttpMethod = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
} as const;

export type ApiHttpMethod = typeof ApiHttpMethod[keyof typeof ApiHttpMethod];

export const ApiHeader = {
  ContentType: 'Content-Type',
  Authorization: 'Authorization',
} as const;

export const ApiContentType = {
  Json: 'application/json',
} as const;

export const WaoApiHost = 'http://waoapi.dev.askok.cn';
// export const WaoApiHost = 'http://192.168.2.120:8080';
export const ApiBaseUrl = {
  Wao: `${WaoApiHost}/api`,
} as const;

export const WaoApiPath = {
  TunnelList: '/tunnel/list',
  NodeVipChannel: '/node/vip/channel',
  UserAccessKey: '/user/access_key',
  UserDetail: '/user/detail',
  UserUpdate: '/user/update',
  UploadImage: '/upload/image',
  GroupLists: '/group/lists',
  AuthQrcode: '/auth/qrcode',
  AuthQrcodeQuery: '/auth/qrcode/query',
  XunfeiAsrAuthToken: '/xunfei/auth/token/asr',
} as const;
