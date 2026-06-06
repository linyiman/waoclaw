import http from 'http';
import { net } from 'electron';

const BIND_HOST = '127.0.0.1';
let proxyServer: http.Server | null = null;
let proxyPort: number | null = null;
let upstreamBaseUrl: string | null = null;
const sseUsageStore = new Map<string, { inputTokens: number; outputTokens: number }>();

export function consumeUsageEntry(): { inputTokens: number; outputTokens: number } | undefined {
  let latest: { inputTokens: number; outputTokens: number } | undefined;
  let latestKey = '';
  for (const [key, val] of sseUsageStore) {
    if (key > latestKey) {
      latestKey = key;
      latest = val;
    }
  }
  sseUsageStore.clear();
  return latest;
}

export function getUsageInjectProxyPort(): number | null {
  return proxyPort;
}

export function setUsageProxyUpstreamUrl(url: string | null): void {
  upstreamBaseUrl = url;
}

export function startUsageInjectProxy(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      void handleInjectRequest(req, res).catch((err) => {
        console.error('[UsageInjectProxy] error:', err);
        if (!res.headersSent) {
          res.writeHead(502);
          res.end('Proxy error');
        }
      });
    });

    server.listen(0, BIND_HOST, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        proxyServer = server;
        proxyPort = addr.port;
        console.log(`[UsageInjectProxy] started on ${BIND_HOST}:${addr.port}`);
        resolve(addr.port);
      } else {
        server.close();
        reject(new Error('Failed to bind usage inject proxy'));
      }
    });

    server.on('error', reject);
  });
}

export function stopUsageInjectProxy(): void {
  if (proxyServer) {
    proxyServer.close();
    proxyServer = null;
    proxyPort = null;
    console.log('[UsageInjectProxy] stopped');
  }
}

async function handleInjectRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!upstreamBaseUrl) {
    console.warn('[UsageInjectProxy] No upstream URL configured, returning 502');
    res.writeHead(502);
    res.end('Proxy not configured');
    return;
  }

  const requestUrl = req.url || '';
  const targetUrl = `${upstreamBaseUrl.replace(/\/+$/, '')}${requestUrl}`;

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = Buffer.concat(chunks);

  let modifiedBody = body;
  try {
    const parsed = JSON.parse(body.toString('utf-8'));
    if (parsed && typeof parsed === 'object') {
      parsed.stream_options = { include_usage: true };
      modifiedBody = Buffer.from(JSON.stringify(parsed), 'utf-8');
    }
  } catch { /* non-JSON, forward as-is */ }

  const response = await net.fetch(targetUrl, {
    method: req.method || 'POST',
    headers: {
      'Content-Type': req.headers['content-type'] || 'application/json',
      'Authorization': req.headers['authorization'] || '',
    },
    body: new Uint8Array(modifiedBody),
  });

  const contentType = response.headers.get('content-type') || '';
  const isStream = contentType.includes('text/event-stream');
  const respHeaders: Record<string, string> = {};
  response.headers.forEach((v, k) => { respHeaders[k] = v; });

  res.writeHead(response.status, respHeaders);

  if (isStream && response.body) {
    const reader = response.body.getReader();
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

        const lines = sseBuf.split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const jsonStr = line.slice(6).trim();
            if (jsonStr === '[DONE]') continue;
            try {
              const data = JSON.parse(jsonStr);
              if (data.usage) {
                const input = data.usage.prompt_tokens ?? data.usage.input ?? data.usage.inputTokens ?? 0;
                const output = data.usage.completion_tokens ?? data.usage.output ?? data.usage.outputTokens ?? 0;
                if (input > 0 && output > 0) {
                  const key = data.id || `resp_${Date.now()}`;
                  sseUsageStore.set(key, { inputTokens: input, outputTokens: output });
                  console.log('[UsageInjectProxy] Extracted usage:', key, { input, output });
                }
              }
            } catch { /* ignore */ }
          }
        }
        const lastNewline = sseBuf.lastIndexOf('\n');
        if (lastNewline >= 0) sseBuf = sseBuf.slice(lastNewline + 1);

        res.write(Buffer.from(value));
        pump();
      }).catch((err) => {
        console.error('[UsageInjectProxy] stream error:', err);
        res.end();
      });
    };
    pump();
  } else {
    const respBody = await response.arrayBuffer();
    res.end(Buffer.from(respBody));
  }
}
