import { ApiBaseUrl, ApiContentType, ApiHeader, ApiHttpMethod } from './constants';

export interface ApiRequestOptions<TBody = unknown> {
  method?: ApiHttpMethod;
  path: string;
  body?: TBody;
  headers?: Record<string, string>;
  includeBearer?: boolean;
  bearerToken?: string;
}

export interface ApiFormDataRequestOptions {
  method?: ApiHttpMethod;
  path: string;
  formData: FormData;
  headers?: Record<string, string>;
  includeBearer?: boolean;
  bearerToken?: string;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public response?: unknown
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

const normalizeBaseUrl = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, '');

const normalizePath = (path: string) => (path.startsWith('/') ? path : `/${path}`);

export const buildApiUrl = (baseUrl: string, path: string) => {
  return `${normalizeBaseUrl(baseUrl)}${normalizePath(path)}`;
};

export const createApiClient = (baseUrl: string) => {
  const resolveHeadersWithBearer = async (
    headers: Record<string, string>,
    includeBearer?: boolean,
    bearerToken?: string
  ) => {
    const resolvedHeaders = { ...headers };
    const shouldIncludeBearer = includeBearer ?? true;
    if (shouldIncludeBearer) {
      const token = bearerToken ?? await window.electron.auth.getAccessToken();
      if (token) {
        resolvedHeaders[ApiHeader.Authorization] = `Bearer ${token}`;
      }
    }
    return resolvedHeaders;
  };

  const request = async <TResponse = unknown, TBody = unknown>(
    options: ApiRequestOptions<TBody>
  ): Promise<TResponse> => {
    const method = options.method ?? ApiHttpMethod.Get;
    const headers = await resolveHeadersWithBearer({
      [ApiHeader.ContentType]: ApiContentType.Json,
      ...(options.headers ?? {}),
    }, options.includeBearer, options.bearerToken);

    const response = await window.electron.api.fetch({
      url: buildApiUrl(baseUrl, options.path),
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    if (!response.ok) {
      const errorMessage = response.error || response.statusText || 'API request failed';
      throw new ApiRequestError(errorMessage, response.status, response.data);
    }

    return response.data as TResponse;
  };

  const requestFormData = async <TResponse = unknown>(
    options: ApiFormDataRequestOptions
  ): Promise<TResponse> => {
    const method = options.method ?? ApiHttpMethod.Post;
    const headers = await resolveHeadersWithBearer({
      ...(options.headers ?? {}),
    }, options.includeBearer, options.bearerToken);
    const response = await fetch(buildApiUrl(baseUrl, options.path), {
      method,
      headers,
      body: options.formData,
    });

    const contentType = response.headers.get('content-type') || '';
    let data: unknown;
    if (contentType.includes('application/json')) {
      data = await response.json();
    } else {
      data = await response.text();
    }

    if (!response.ok) {
      const message = typeof data === 'object' && data !== null && 'message' in data
        ? String((data as { message?: unknown }).message ?? 'API request failed')
        : response.statusText || 'API request failed';
      throw new ApiRequestError(message, response.status, data);
    }

    return data as TResponse;
  };

  return {
    request,
    requestFormData,
  };
};

export const waoApiClient = createApiClient(ApiBaseUrl.Wao);
