import Hls, {
  type Loader,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
  type LoaderStats,
} from 'hls.js';
import { buildApiUrl, normalizeApiBase } from './apiBase';

type GasRpcMethodName =
  | 'gasApiDispatch'
  | 'gasProxyImageBase64'
  | 'gasProxyImagesBatch'
  | 'gasHlsProxy'
  | 'gasFetchBinaryBase64';

interface GasScriptRunner {
  withSuccessHandler: (cb: (result: unknown) => void) => GasScriptRunner;
  withFailureHandler: (cb: (err: unknown) => void) => GasScriptRunner;
  gasApiDispatch: (req: unknown) => void;
  gasProxyImageBase64: (imageUrl: string) => void;
  gasProxyImagesBatch: (imageUrls: string[]) => void;
  gasHlsProxy: (req: unknown) => void;
  gasFetchBinaryBase64: (req: unknown) => void;
}

interface GasWindow extends Window {
  google?: {
    script?: {
      run?: GasScriptRunner;
    };
  };
}

interface GasApiResponseDto {
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  bodyText: string;
}

interface GasImageProxyDto {
  ok: boolean;
  dataUrl: string;
  error?: string;
}

interface GasHlsProxyDto {
  ok: boolean;
  status: number;
  contentType: string;
  contentRange?: string;
  acceptRanges?: string;
  isM3u8: boolean;
  bodyText?: string;
  bodyBase64?: string;
  error?: string;
}

export function isGasRuntime(apiBaseUrl?: string): boolean {
  if (typeof window === 'undefined') return false;
  // If an explicit external worker URL is configured, respect HTTP worker routing.
  if (apiBaseUrl && normalizeApiBase(apiBaseUrl)) {
    return false;
  }
  return Boolean((window as GasWindow).google?.script?.run);
}

function getGasRunner(): GasScriptRunner {
  const runner = (window as GasWindow).google?.script?.run;
  if (!runner) {
    throw new Error('GAS runtime is not available');
  }
  return runner;
}

function callGasFunction<T>(fnName: GasRpcMethodName, ...args: unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    try {
      const runner = getGasRunner();
      const configured = runner
        .withSuccessHandler((res) => resolve(res as T))
        .withFailureHandler((err) => {
          if (err instanceof Error) reject(err);
          else reject(new Error(typeof err === 'string' ? err : String(err ?? 'GAS RPC error')));
        });
      switch (fnName) {
        case 'gasApiDispatch':
          configured.gasApiDispatch(args[0]);
          break;
        case 'gasProxyImageBase64':
          configured.gasProxyImageBase64(String(args[0] ?? ''));
          break;
        case 'gasProxyImagesBatch':
          configured.gasProxyImagesBatch(Array.isArray(args[0]) ? (args[0] as string[]) : []);
          break;
        case 'gasHlsProxy':
          configured.gasHlsProxy(args[0]);
          break;
        case 'gasFetchBinaryBase64':
          configured.gasFetchBinaryBase64(args[0]);
          break;
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function normalizeHeadersRecord(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(headersInit)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export async function apiFetch(
  path: string,
  init?: RequestInit,
  apiBaseUrl?: string,
): Promise<Response> {
  if (!isGasRuntime(apiBaseUrl)) {
    return fetch(buildApiUrl(path, apiBaseUrl), init);
  }

  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const method = String(init?.method ?? 'GET').toUpperCase();
  const headers = normalizeHeadersRecord(init?.headers);
  let body: string | undefined;
  if (typeof init?.body === 'string') {
    body = init.body;
  } else if (init?.body != null) {
    body = String(init.body);
  }

  const dto = await callGasFunction<GasApiResponseDto>('gasApiDispatch', {
    method,
    path: cleanPath,
    headers,
    body,
  });

  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const respHeaders = new Headers(dto?.headers ?? { 'Content-Type': 'application/json; charset=utf-8' });
  const status = typeof dto?.status === 'number' && dto.status >= 200 ? dto.status : 500;
  return new Response(dto?.bodyText ?? '', {
    status,
    headers: respHeaders,
  });
}

interface GasImagesBatchDto {
  ok: boolean;
  results?: Record<string, string>;
}

const IMAGE_CACHE_MAX = 500;
const IMAGE_BATCH_MAX = 8;
const imageDataUrlCache = new Map<string, string>();
const inFlightImages = new Map<string, Promise<string>>();

let pendingBatchUrls: Array<{
  url: string;
  resolve: (dataUrl: string) => void;
}> = [];
let pendingBatchTimer: ReturnType<typeof setTimeout> | null = null;

function cacheImageDataUrl(key: string, dataUrl: string): void {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return;
  if (imageDataUrlCache.size >= IMAGE_CACHE_MAX) {
    const oldest = imageDataUrlCache.keys().next().value;
    if (oldest !== undefined) imageDataUrlCache.delete(oldest);
  }
  imageDataUrlCache.set(key, dataUrl);
}

function flushImageProxyBatch(): void {
  if (pendingBatchTimer !== null) {
    clearTimeout(pendingBatchTimer);
    pendingBatchTimer = null;
  }
  if (pendingBatchUrls.length === 0) return;

  const batch = pendingBatchUrls.splice(0, IMAGE_BATCH_MAX);
  if (pendingBatchUrls.length > 0) {
    pendingBatchTimer = setTimeout(flushImageProxyBatch, 0);
  }

  if (batch.length === 1) {
    const item = batch[0];
    callGasFunction<GasImageProxyDto>('gasProxyImageBase64', item.url)
      .then((dto) => {
        const val = dto?.ok && dto.dataUrl && dto.dataUrl.startsWith('data:image/') ? dto.dataUrl : '';
        if (val) cacheImageDataUrl(item.url, val);
        item.resolve(val);
      })
      .catch(() => item.resolve(''));
    return;
  }

  const urls = batch.map((b) => b.url);
  callGasFunction<GasImagesBatchDto>('gasProxyImagesBatch', urls)
    .then((dto) => {
      const map = dto?.results ?? {};
      for (const item of batch) {
        const raw = map[item.url] ?? '';
        const val = raw && raw.startsWith('data:image/') ? raw : '';
        if (val) cacheImageDataUrl(item.url, val);
        item.resolve(val);
      }
    })
    .catch(() => {
      for (const item of batch) {
        item.resolve('');
      }
    });
}

export async function gasProxyImageDataUrl(imageUrl: string): Promise<string> {
  const trimmed = String(imageUrl ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:image/')) return trimmed;

  const cached = imageDataUrlCache.get(trimmed);
  if (cached) {
    imageDataUrlCache.delete(trimmed);
    imageDataUrlCache.set(trimmed, cached);
    return cached;
  }

  const pending = inFlightImages.get(trimmed);
  if (pending) return pending;

  const task = new Promise<string>((resolve) => {
    pendingBatchUrls.push({ url: trimmed, resolve });
    if (pendingBatchUrls.length >= IMAGE_BATCH_MAX) {
      flushImageProxyBatch();
    } else if (pendingBatchTimer === null) {
      pendingBatchTimer = setTimeout(flushImageProxyBatch, 16);
    }
  }).finally(() => {
    inFlightImages.delete(trimmed);
  });

  inFlightImages.set(trimmed, task);
  return task;
}

function decodeBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseHlsProxyRequestTarget(rawUrl: string): { url: string; ref?: string } {
  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'https://localhost';
  try {
    const parsed = new URL(rawUrl, origin);
    if (parsed.pathname.endsWith('/api/hls-proxy')) {
      const targetUrl = parsed.searchParams.get('url') ?? '';
      const ref = parsed.searchParams.get('ref') ?? undefined;
      if (targetUrl) {
        return { url: targetUrl, ref };
      }
    }
  } catch {
    // Fall back to treating input directly as target URL
  }
  return { url: rawUrl };
}

export async function gasFetchHlsProxy(
  input: RequestInfo | URL,
  init?: RequestInit,
  customUa?: string,
  customReferer?: string,
): Promise<Response> {
  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const { url, ref } = parseHlsProxyRequestTarget(rawUrl);
  const reqHeaders = normalizeHeadersRecord(init?.headers);
  const range = reqHeaders.Range || reqHeaders.range || undefined;
  const ua = reqHeaders['x-custom-ua'] || customUa || undefined;

  const dto = await callGasFunction<GasHlsProxyDto>('gasHlsProxy', {
    url,
    ref: ref || customReferer || undefined,
    ua,
    range,
  });

  if (init?.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const status = typeof dto?.status === 'number' && dto.status >= 200 ? dto.status : 502;
  const respHeaders = new Headers();
  respHeaders.set('Content-Type', dto?.contentType || 'application/octet-stream');
  if (dto?.contentRange) respHeaders.set('Content-Range', dto.contentRange);
  if (dto?.acceptRanges) respHeaders.set('Accept-Ranges', dto.acceptRanges);

  if (!dto?.ok) {
    return new Response(dto?.error || 'HLS proxy error', {
      status,
      headers: respHeaders,
    });
  }

  if (dto.isM3u8 || typeof dto.bodyText === 'string') {
    return new Response(dto.bodyText ?? '', {
      status,
      headers: respHeaders,
    });
  }

  const bytes = decodeBase64ToUint8Array(dto.bodyBase64 ?? '');
  return new Response(bytes, {
    status,
    headers: respHeaders,
  });
}

function createInitialStats(): LoaderStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

export function createGasHlsLoaderClass(
  buildHeaders?: () => Record<string, string>,
): typeof Hls.DefaultConfig.loader {
  class GasHlsLoader implements Loader<LoaderContext> {
    context: LoaderContext | null = null;
    stats: LoaderStats = createInitialStats();
    private aborted = false;
    private lastHeaders: Record<string, string> = {};

    destroy(): void {
      this.aborted = true;
      this.context = null;
    }

    abort(): void {
      this.aborted = true;
      this.stats.aborted = true;
    }

    getCacheAge(): number | null {
      return null;
    }

    getResponseHeader(name: string): string | null {
      return this.lastHeaders[name.toLowerCase()] ?? null;
    }

    load(
      context: LoaderContext,
      _config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>,
    ): void {
      this.context = context;
      this.aborted = false;
      this.stats = createInitialStats();
      const startTime = performance.now();
      this.stats.loading.start = startTime;

      const { url, ref } = parseHlsProxyRequestTarget(context.url);
      const customHeaders = buildHeaders?.() ?? {};
      const ua = customHeaders['x-custom-ua'] || undefined;

      let range: string | undefined;
      if (
        typeof context.rangeStart === 'number' &&
        typeof context.rangeEnd === 'number' &&
        context.rangeEnd > context.rangeStart
      ) {
        range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`;
      } else if (context.headers?.Range || context.headers?.range) {
        range = context.headers.Range || context.headers.range;
      }

      callGasFunction<GasHlsProxyDto>('gasHlsProxy', {
        url,
        ref,
        ua,
        range,
      })
        .then((dto) => {
          if (this.aborted) {
            callbacks.onAbort?.(this.stats, context, null);
            return;
          }

          if (!dto?.ok) {
            callbacks.onError(
              { code: dto?.status || 502, text: dto?.error || 'HLS proxy error' },
              context,
              null,
              this.stats,
            );
            return;
          }

          const endTime = performance.now();
          this.stats.loading.first = endTime;
          this.stats.loading.end = endTime;
          this.lastHeaders = {
            'content-type': dto.contentType || 'application/octet-stream',
            ...(dto.contentRange ? { 'content-range': dto.contentRange } : {}),
            ...(dto.acceptRanges ? { 'accept-ranges': dto.acceptRanges } : {}),
          };

          let data: string | ArrayBuffer;
          let byteLength = 0;

          if (context.responseType === 'arraybuffer') {
            if (typeof dto.bodyBase64 === 'string') {
              const u8 = decodeBase64ToUint8Array(dto.bodyBase64);
              byteLength = u8.byteLength;
              data = u8.buffer;
            } else {
              const encoded = new TextEncoder().encode(dto.bodyText ?? '');
              byteLength = encoded.byteLength;
              data = encoded.buffer;
            }
          } else {
            if (typeof dto.bodyText === 'string') {
              data = dto.bodyText;
              byteLength = data.length;
            } else {
              const u8 = decodeBase64ToUint8Array(dto.bodyBase64 ?? '');
              byteLength = u8.byteLength;
              data = new TextDecoder().decode(u8);
            }
          }

          this.stats.loaded = byteLength;
          this.stats.total = byteLength;
          this.stats.chunkCount = 1;

          callbacks.onSuccess(
            { url: context.url, data },
            this.stats,
            context,
            null,
          );
        })
        .catch((err) => {
          if (this.aborted) {
            callbacks.onAbort?.(this.stats, context, null);
            return;
          }
          callbacks.onError(
            {
              code: 0,
              text: err instanceof Error ? err.message : 'GAS HLS load failed',
            },
            context,
            null,
            this.stats,
          );
        });
    }
  }

  return GasHlsLoader as unknown as typeof Hls.DefaultConfig.loader;
}
