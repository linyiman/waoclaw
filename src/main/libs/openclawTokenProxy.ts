import http from 'http';
import { net } from 'electron';

const PROXY_BIND_HOST = '127.0.0.1';

let proxyServer: http.Server | null = null;
let proxyPort: number | null = null;

// Injected dependencies
let tokenGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;
let tokenRefresher: ((reason: string) => Promise<string | null>) | null = null;
let serverBaseUrlGetter: (() => string) | null = null;

// Usage extraction state — extracted from SSE response when include_usage is enabled
let latestUsage: { inputTokens: number; outputTokens: number } | null = null;

export function consumeLatestUsage(): { inputTokens: number; outputTokens: number } | null {
  const usage = latestUsage;
  latestUsage = null;
  return usage;
}

/** Read latest usage without consuming it (peek only). */
export function peekLatestUsage(): { inputTokens: number; outputTokens: number } | null {
  return latestUsage;
}

// WaoAIDC upstream target (actual API URL, used when proxy routes WaoAIDC requests)
let waoAIDCBaseUrl: string | null = null;

// The proxy auth token value (${LOBSTER_PROXY_TOKEN}) used by WaoClawAI server requests
let proxyAuthToken: string | null = null;

// Generic provider upstream targets — keyed by provider name, value is the API base URL.
// Used when a provider's normalizeBaseUrl rewrites to the proxy with a /{providerKey}/v1 prefix.
// The upstreamBaseUrl stores the full original base URL (including /v1) so we can
// simply append the remaining path from the incoming request.
const providerUpstreams = new Map<string, string>();

/**
 * Register an arbitrary provider's actual API base URL so the TokenProxy can
 * forward requests that arrive with a /{providerKey}/... path prefix.
 * Stores the URL as-is (minus trailing slash).
 */
export function setProviderProxyTarget(providerKey: string, baseUrl: string): void {
  // Keep the upstream URL as-is (minus trailing slash). The incoming path from
  // OpenClaw (e.g. /qwen/chat/completions or /qwen/messages) has no /v1 prefix,
  // so we rely on the upstream URL already containing the correct path structure.
  const normalized = baseUrl.replace(/\/+$/, '');
  providerUpstreams.set(providerKey, normalized);
  console.log(`[OpenClawTokenProxy] Registered upstream for provider "${providerKey}": ${normalized}`);
}

/**
 * Register the actual WaoAIDC API base URL so the TokenProxy knows
 * where to forward WaoAIDC requests.
 * The input is the normalized URL (ends with /v1 from normalizeWaoAIDCBaseUrl).
 * We strip the trailing /v1 so req.url (e.g. /v1/chat/completions) can be
 * safely appended without duplicating paths.
 */
export function setWaoAIDCProxyTarget(baseUrl: string): void {
  // Strip trailing /v1 (or /v1/) to avoid path duplication when req.url is appended
  waoAIDCBaseUrl = baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
  console.log('[OpenClawTokenProxy] WaoAIDC proxy target set:', waoAIDCBaseUrl);
}

/**
 * Register the proxy auth token used to identify WaoClawAI server requests.
 * When a request's Authorization header matches this token, it's routed
 * to the WaoClawAI server upstream; otherwise it's routed to WaoAIDC.
 */
export function setProxyAuthToken(token: string): void {
  proxyAuthToken = token;
  console.log('[OpenClawTokenProxy] Proxy auth token registered');
}

export type OpenClawTokenProxyConfig = {
  getAuthTokens: () => { accessToken: string; refreshToken: string } | null;
  refreshToken: (reason: string) => Promise<string | null>;
  getServerBaseUrl: () => string;
};

export function startOpenClawTokenProxy(config: OpenClawTokenProxyConfig): Promise<{ port: number }> {
  tokenGetter = config.getAuthTokens;
  tokenRefresher = config.refreshToken;
  serverBaseUrlGetter = config.getServerBaseUrl;

  return new Promise((resolve, reject) => {
    if (proxyServer) {
      if (proxyPort) {
        resolve({ port: proxyPort });
        return;
      }
      reject(new Error('Token proxy is starting'));
      return;
    }

    const server = http.createServer(handleRequest);

    server.listen(0, PROXY_BIND_HOST, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        proxyPort = addr.port;
        proxyServer = server;
        console.log(`[OpenClawTokenProxy] started on ${PROXY_BIND_HOST}:${proxyPort} - ready to inject include_usage`);
        resolve({ port: proxyPort });
      } else {
        server.close();
        reject(new Error('Failed to bind token proxy'));
      }
    });

    server.on('error', (err) => {
      console.error('[OpenClawTokenProxy] server error:', err);
      reject(err);
    });
  });
}

export function stopOpenClawTokenProxy(): void {
  if (proxyServer) {
    proxyServer.close();
    proxyServer = null;
    proxyPort = null;
    console.log('[OpenClawTokenProxy] stopped');
  }
}

export function getOpenClawTokenProxyPort(): number | null {
  return proxyPort;
}

function collectRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  try {
    console.log(`[OpenClawTokenProxy] Incoming request: ${req.method} ${req.url}`);

    const body = await collectRequestBody(req);

    // Determine upstream by comparing the incoming Authorization header
    // DeepSeek (Anthropic format) sends API key via x-api-key, while OpenAI format uses Authorization: Bearer
    const bearerAuth = (req.headers['authorization'] as string || '').replace(/^Bearer\s+/i, '').trim();
    const xApiKey = (req.headers['x-api-key'] as string || '').trim();
    const incomingAuth = bearerAuth || xApiKey;
    const isAnthropicFormat = !!xApiKey;

    // Inject stream_options.include_usage into the request so the API returns token usage in SSE.
    // NOTE: Anthropic-format requests (x-api-key) do NOT support stream_options — the field is
    // OpenAI-specific. For Anthropic format, token usage is always included in message_delta events.
    let modifiedBody = body;
    if (!isAnthropicFormat) {
      try {
        const parsed = JSON.parse(body.toString('utf-8'));
        if (parsed && typeof parsed === 'object') {
          parsed.stream_options = { include_usage: true };
          modifiedBody = Buffer.from(JSON.stringify(parsed), 'utf-8');
          console.log('[OpenClawTokenProxy] Successfully injected stream_options.include_usage=true into request');
        }
      } catch (e) { 
        console.log('[OpenClawTokenProxy] Request body is not JSON, skipping include_usage injection');
      }
    } else {
      console.log('[OpenClawTokenProxy] Anthropic-format request — skipping stream_options injection (not supported)');
    }

    const tokens = tokenGetter?.();
    const serverBaseUrl = serverBaseUrlGetter?.();

    // If request uses the proxy auth token → WaoClawAI server upstream
    const isWaoClawAIServer = proxyAuthToken !== null && incomingAuth === proxyAuthToken && !!serverBaseUrl;

    if (isWaoClawAIServer) {
      // Route to WaoClawAI server via api/proxy prefix
      if (!tokens?.accessToken) {
        console.log('[OpenClawTokenProxy] No server auth tokens available for WaoClawAI request');
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No server auth tokens available' }));
        return;
      }
      const upstreamPath = `/api/proxy${req.url || '/'}`;
      const upstreamUrl = `${serverBaseUrl}${upstreamPath}`;
      const result = await forwardRequest(upstreamUrl, req.method || 'POST', tokens.accessToken, modifiedBody, req.headers);

      if ((result.status === 401 || result.status === 403) && tokenRefresher) {
        console.log(`[OpenClawTokenProxy] received ${result.status}, attempting token refresh`);
        const newToken = await tokenRefresher('openclaw-proxy');
        if (newToken) {
          const retryResult = await forwardRequest(upstreamUrl, req.method || 'POST', newToken, body, req.headers);
          pipeResponse(retryResult, res);
          return;
        }
      }

      pipeResponse(result, res);
      return;
    }

    // Try generic provider upstream routing by URL prefix: /{providerKey}/...
    // MUST be checked before WaoAIDC fallback, otherwise DeepSeek/other providers
    // with a truthy incomingAuth would be swallowed by the WaoAIDC catch-all.
    if (req.url) {
      // Match /{providerKey}/... and extract the remaining path
      const firstSlash = req.url.indexOf('/', 1);
      if (firstSlash > 0) {
        const providerKey = req.url.substring(1, firstSlash);
        const restPath = req.url.substring(firstSlash);
        const upstreamBase = providerUpstreams.get(providerKey);
        if (upstreamBase) {
          const upstreamUrl = `${upstreamBase}${restPath}`;
          console.log(`[OpenClawTokenProxy] Routing provider "${providerKey}" upstream: ${upstreamUrl}`);
          const result = await forwardRequest(upstreamUrl, req.method || 'POST', incomingAuth, modifiedBody, req.headers, !!xApiKey);
          pipeResponse(result, res);
          return;
        }
      }
    }

    // WaoAIDC catch-all (no URL prefix matched)
    if (waoAIDCBaseUrl !== null && incomingAuth) {
      const upstreamUrl = `${waoAIDCBaseUrl}${req.url || '/'}`;
      console.log(`[OpenClawTokenProxy] Routing to WaoAIDC upstream: ${upstreamUrl}`);
      const result = await forwardRequest(upstreamUrl, req.method || 'POST', incomingAuth, modifiedBody, req.headers);
      pipeResponse(result, res);
    } else {
      console.log('[OpenClawTokenProxy] No matching upstream target for request');
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No upstream target available' }));
    }
  } catch (err) {
    console.error('[OpenClawTokenProxy] request handling error:', err);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Token proxy upstream error' }));
    }
  }
}

type UpstreamResult = {
  status: number;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream | Buffer;
  isStream: boolean;
};

async function forwardRequest(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  /** Set to true when the original request used x-api-key (Anthropic format) instead of Authorization: Bearer */
  useXApiKey?: boolean,
): Promise<UpstreamResult> {
  const headers: Record<string, string> = {
    'Content-Type': incomingHeaders['content-type'] || 'application/json',
  };

  if (useXApiKey) {
    headers['x-api-key'] = accessToken;
  } else {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  // Forward accept header for SSE streaming
  if (incomingHeaders.accept) {
    headers['Accept'] = incomingHeaders.accept;
  }

  const resp = await net.fetch(url, {
    method,
    headers,
    body: body.length > 0 ? new Uint8Array(body) : undefined,
  });

  const contentType = resp.headers.get('content-type') || '';
  const isStream = contentType.includes('text/event-stream');

  const responseHeaders: Record<string, string> = {};
  resp.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  if (isStream && resp.body) {
    return {
      status: resp.status,
      headers: responseHeaders,
      body: resp.body as unknown as NodeJS.ReadableStream,
      isStream: true,
    };
  }

  const respBuffer = Buffer.from(await resp.arrayBuffer());
  return {
    status: resp.status,
    headers: responseHeaders,
    body: respBuffer,
    isStream: false,
  };
}

function pipeResponse(result: UpstreamResult, res: http.ServerResponse): void {
  res.writeHead(result.status, result.headers);

  if (result.isStream && 'pipe' in result.body && typeof (result.body as NodeJS.ReadableStream).pipe === 'function') {
    (result.body as NodeJS.ReadableStream).pipe(res);
  } else if (Buffer.isBuffer(result.body)) {
    res.end(result.body);
  } else {
    // Web ReadableStream from net.fetch — need to consume manually
    const webStream = result.body as unknown as ReadableStream<Uint8Array>;
    const reader = webStream.getReader();
    let sseBuf = '';
    const decoder = new TextDecoder();
    const pump = (): void => {
      reader.read().then(({ done, value }) => {
        if (done) {
          res.end();
          return;
        }
        const text = decoder.decode(value, { stream: true });
        sseBuf += text;

        // Parse SSE lines for usage data
        // Only parse complete lines (those terminated by \n). The last line
        // may be incomplete if the chunk was split mid-stream; it stays in
        // sseBuf and will be parsed when the rest arrives.
        const endsWithNewline = sseBuf.endsWith('\n');
        const lines = sseBuf.split('\n');
        const parseableCount = endsWithNewline ? lines.length : lines.length - 1;
        for (let i = 0; i < parseableCount; i++) {
          const line = lines[i];
          if (line.startsWith('data: ')) {
            const jsonStr = line.slice(6).trim();
            if (jsonStr === '[DONE]') continue;
            try {
              const data = JSON.parse(jsonStr);
              // Extract usage from various response formats:
              // 1. OpenAI format: data.usage.prompt_tokens / data.usage.completion_tokens
              // 2. Anthropic message_delta: data.usage.output_tokens (input_tokens from message_start)
              // 3. Anthropic message_start: data.message.usage.input_tokens
              // 4. Generic CamelCase: data.usage.inputTokens / data.usage.outputTokens
              let input = 0;
              let output = 0;
              if (data.usage) {
                input = data.usage.prompt_tokens ?? data.usage.input_tokens ?? data.usage.input ?? data.usage.inputTokens ?? 0;
                output = data.usage.completion_tokens ?? data.usage.output_tokens ?? data.usage.output ?? data.usage.outputTokens ?? 0;
              }
              // Anthropic message_start: usage is nested under data.message.usage
              if (!input && !output && data.message?.usage) {
                input = data.message.usage.input_tokens ?? 0;
                output = data.message.usage.output_tokens ?? 0;
              }
              if (input > 0 || output > 0) {
                // Merge with existing latestUsage so we don't lose values from different SSE events
                // (e.g. input_tokens from message_start + output_tokens from message_delta)
                const prev = latestUsage;
                latestUsage = {
                  inputTokens: input > 0 ? input : (prev?.inputTokens ?? 0),
                  outputTokens: output > 0 ? output : (prev?.outputTokens ?? 0),
                };
                console.log('[OpenClawTokenProxy] Extracted token usage:', latestUsage);
              }
            } catch { /* skip parse errors from partial chunks */ }
          }
        }
        const lastNewline = sseBuf.lastIndexOf('\n');
        if (lastNewline >= 0) sseBuf = sseBuf.slice(lastNewline + 1);

        res.write(value);
        pump();
      }).catch((err) => {
        console.error('[OpenClawTokenProxy] stream read error:', err);
        res.end();
      });
    };
    pump();
  }
}
