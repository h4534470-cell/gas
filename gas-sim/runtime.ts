import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export interface MockUpstreamRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  payload?: string | Uint8Array;
  followRedirects: boolean;
  muteHttpExceptions: boolean;
}

export interface MockUpstreamResponse {
  status: number;
  headers?: Record<string, string | string[]>;
  body: string | Uint8Array | Buffer;
}

export type MockUpstreamHandler = (req: MockUpstreamRequest) => MockUpstreamResponse;

const FORBIDDEN_GAS_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'accept-encoding',
]);

function toSignedGasBytes(buf: Uint8Array): number[] {
  const out = new Array<number>(buf.length);
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i] & 0xff;
    out[i] = b > 127 ? b - 256 : b;
  }
  return out;
}

function fromSignedGasBytes(bytes: number[]): Buffer {
  const out = Buffer.allocUnsafe(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] & 0xff;
  }
  return out;
}

export class GasSimulatorEnvironment {
  private readonly scriptProps = new Map<string, string>();
  private readonly userProps = new Map<string, string>();
  private readonly cacheStore = new Map<string, { value: string; expiresAt: number }>();
  private readonly logs: string[] = [];
  private readonly htmlFiles = new Map<string, string>();
  private codeGsSource = '';
  private upstreamHandler: MockUpstreamHandler;
  public readonly upstreamCallLog: MockUpstreamRequest[] = [];

  constructor(options?: {
    codeGsPath?: string;
    indexHtmlPath?: string;
    initialScriptProperties?: Record<string, string>;
    upstreamHandler?: MockUpstreamHandler;
  }) {
    const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    const codePath = options?.codeGsPath ?? path.join(rootDir, 'gas/Code.gs');
    const htmlPath = options?.indexHtmlPath ?? path.join(rootDir, 'gas/Index.html');

    if (fs.existsSync(codePath)) {
      this.codeGsSource = fs.readFileSync(codePath, 'utf8');
    }
    if (fs.existsSync(htmlPath)) {
      this.htmlFiles.set('Index', fs.readFileSync(htmlPath, 'utf8'));
    }
    if (options?.initialScriptProperties) {
      for (const [k, v] of Object.entries(options.initialScriptProperties)) {
        this.scriptProps.set(k, v);
      }
    }

    this.upstreamHandler =
      options?.upstreamHandler ??
      ((req) => ({
        status: 404,
        headers: { 'content-type': 'text/plain' },
        body: `Unmocked upstream URL in simulator: ${req.url}`,
      }));
  }

  setCodeGs(source: string): void {
    this.codeGsSource = source;
  }

  setHtmlFile(name: string, content: string): void {
    this.htmlFiles.set(name, content);
  }

  setUpstreamHandler(handler: MockUpstreamHandler): void {
    this.upstreamHandler = handler;
  }

  setScriptProperty(key: string, value: string): void {
    this.scriptProps.set(key, value);
  }

  getScriptProperty(key: string): string | null {
    return this.scriptProps.get(key) ?? null;
  }

  getCacheSnapshot(): Map<string, string> {
    const now = Date.now();
    const out = new Map<string, string>();
    for (const [k, entry] of this.cacheStore.entries()) {
      if (entry.expiresAt > now) {
        out.set(k, entry.value);
      }
    }
    return out;
  }

  clearCache(): void {
    this.cacheStore.clear();
  }

  getLogs(): string[] {
    return [...this.logs];
  }

  private makePropsApi(store: Map<string, string>) {
    return {
      getProperty(key: string): string | null {
        return store.has(key) ? store.get(key)! : null;
      },
      setProperty(key: string, value: string): void {
        store.set(String(key), String(value));
      },
      deleteProperty(key: string): void {
        store.delete(String(key));
      },
      getProperties(): Record<string, string> {
        return Object.fromEntries(store.entries());
      },
    };
  }

  private makeCacheApi() {
    const store = this.cacheStore;
    const getLive = (key: string): string | null => {
      if (key.length > 250) {
        throw new Error(`CacheService key exceeds 250 chars (${key.length})`);
      }
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        store.delete(key);
        return null;
      }
      return entry.value;
    };
    const putOne = (key: string, value: string, expirationInSeconds = 600): void => {
      if (key.length > 250) {
        throw new Error(`CacheService key exceeds 250 chars (${key.length})`);
      }
      const strVal = String(value);
      const byteLen = Buffer.byteLength(strVal, 'utf8');
      if (byteLen > 100 * 1024) {
        throw new Error(`CacheService value exceeds 100KB limit (${byteLen} bytes) for key ${key}`);
      }
      const ttlSec = Math.max(1, Math.min(21600, Math.floor(expirationInSeconds || 600)));
      store.set(key, { value: strVal, expiresAt: Date.now() + ttlSec * 1000 });
    };

    return {
      get: getLive,
      put: putOne,
      getAll(keys: string[]): Record<string, string> {
        const res: Record<string, string> = {};
        for (const k of keys) {
          const val = getLive(String(k));
          if (val !== null) res[String(k)] = val;
        }
        return res;
      },
      putAll(values: Record<string, string>, expirationInSeconds = 600): void {
        for (const [k, v] of Object.entries(values)) {
          putOne(k, v, expirationInSeconds);
        }
      },
      remove(key: string): void {
        store.delete(String(key));
      },
      removeAll(keys: string[]): void {
        for (const k of keys) store.delete(String(k));
      },
    };
  }

  private executeUpstreamFetch(url: string, params: Record<string, unknown> = {}) {
    const method = String(params.method || 'GET').toUpperCase();
    const rawHeaders = (params.headers ?? {}) as Record<string, string>;
    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (FORBIDDEN_GAS_HEADERS.has(k.toLowerCase())) {
        throw new Error(`Attribute provided with invalid value: Header:${k}`);
      }
      normalizedHeaders[k] = String(v);
    }
    if (
      typeof params.contentType === 'string' &&
      params.contentType.trim() &&
      !Object.keys(normalizedHeaders).some((k) => k.toLowerCase() === 'content-type')
    ) {
      normalizedHeaders['Content-Type'] = params.contentType.trim();
    }

    const followRedirects = params.followRedirects !== false;
    const muteHttpExceptions = Boolean(params.muteHttpExceptions);

    const reqObj: MockUpstreamRequest = {
      url: String(url),
      method,
      headers: normalizedHeaders,
      payload: params.payload as string | Uint8Array | undefined,
      followRedirects,
      muteHttpExceptions,
    };
    this.upstreamCallLog.push(reqObj);

    const res = this.upstreamHandler(reqObj);
    if (!muteHttpExceptions && res.status >= 400) {
      throw new Error(`Request failed for ${url} returned code ${res.status}`);
    }

    const bodyBuf =
      typeof res.body === 'string'
        ? Buffer.from(res.body, 'utf8')
        : Buffer.from(res.body);

    const outHeaders: Record<string, string | string[]> = {};
    if (res.headers) {
      for (const [k, v] of Object.entries(res.headers)) {
        outHeaders[k] = v;
      }
    }

    const contentTypeRaw =
      (Object.entries(outHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] as
        | string
        | undefined) ?? 'application/octet-stream';

    return {
      getResponseCode: () => res.status,
      getContentText: (charset = 'utf-8') => {
        const lower = charset.toLowerCase();
        if (lower === 'utf-8' || lower === 'utf8') return bodyBuf.toString('utf8');
        if (lower === 'latin1' || lower === 'iso-8859-1') return bodyBuf.toString('latin1');
        return bodyBuf.toString('utf8');
      },
      getContent: () => toSignedGasBytes(bodyBuf),
      getAllHeaders: () => ({ ...outHeaders }),
      getHeaders: () => ({ ...outHeaders }),
      getBlob: () => ({
        getBytes: () => toSignedGasBytes(bodyBuf),
        getContentType: () => contentTypeRaw,
        getDataAsString: () => bodyBuf.toString('utf8'),
      }),
    };
  }

  private createGasGlobals(): Record<string, unknown> {
    const self = this;

    const Utilities = {
      DigestAlgorithm: {
        MD5: 'md5',
        SHA_1: 'sha1',
        SHA_256: 'sha256',
        SHA_512: 'sha512',
      },
      Charset: {
        UTF_8: 'UTF_8',
      },
      base64Encode(input: string | number[]): string {
        if (typeof input === 'string') {
          return Buffer.from(input, 'utf8').toString('base64');
        }
        return fromSignedGasBytes(input).toString('base64');
      },
      base64Decode(b64: string): number[] {
        return toSignedGasBytes(Buffer.from(String(b64), 'base64'));
      },
      base64EncodeWebSafe(input: string | number[]): string {
        const b64 = this.base64Encode(input);
        return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
      },
      computeDigest(algorithm: string, input: string | number[]): number[] {
        const algo = String(algorithm).toLowerCase();
        const buf =
          typeof input === 'string' ? Buffer.from(input, 'utf8') : fromSignedGasBytes(input);
        const digest = crypto.createHash(algo).update(buf).digest();
        return toSignedGasBytes(digest);
      },
      computeHmacSha256Signature(input: string | number[], key: string | number[]): number[] {
        const inBuf =
          typeof input === 'string' ? Buffer.from(input, 'utf8') : fromSignedGasBytes(input);
        const keyBuf =
          typeof key === 'string' ? Buffer.from(key, 'utf8') : fromSignedGasBytes(key);
        const sig = crypto.createHmac('sha256', keyBuf).update(inBuf).digest();
        return toSignedGasBytes(sig);
      },
      newBlob(data: string | number[], contentType = 'application/octet-stream') {
        const buf =
          typeof data === 'string' ? Buffer.from(data, 'utf8') : fromSignedGasBytes(data);
        return {
          getBytes: () => toSignedGasBytes(buf),
          getDataAsString: (charset = 'utf-8') =>
            charset.toLowerCase().includes('utf') ? buf.toString('utf8') : buf.toString('latin1'),
          getContentType: () => contentType,
        };
      },
      getUuid: () => crypto.randomUUID(),
      sleep(_ms: number) {
        // Simulated synchronous sleep (no-op in tests for speed)
      },
    };

    const HtmlService = {
      XFrameOptionsMode: {
        ALLOWALL: 'ALLOWALL',
        DEFAULT: 'DEFAULT',
      },
      createHtmlOutputFromFile(filename: string) {
        const html = self.htmlFiles.get(filename);
        if (html === undefined) {
          throw new Error(`No HTML file named ${filename} was found.`);
        }
        let title = '';
        const metaTags: Array<{ name: string; content: string }> = [];
        let xframe = 'DEFAULT';
        const output = {
          setTitle(t: string) {
            title = t;
            return output;
          },
          getTitle: () => title,
          addMetaTag(name: string, content: string) {
            metaTags.push({ name, content });
            return output;
          },
          getMetaTags: () => [...metaTags],
          setXFrameOptionsMode(mode: string) {
            xframe = mode;
            return output;
          },
          getXFrameOptionsMode: () => xframe,
          getContent: () => html,
        };
        return output;
      },
    };

    const ContentService = {
      MimeType: {
        JSON: 'JSON',
        TEXT: 'TEXT',
      },
      createTextOutput(content: string) {
        let mimeType = 'TEXT';
        const output = {
          setMimeType(mime: string) {
            mimeType = mime;
            return output;
          },
          getMimeType: () => mimeType,
          getContent: () => String(content),
        };
        return output;
      },
    };

    const UrlFetchApp = {
      fetch(url: string, params?: Record<string, unknown>) {
        return self.executeUpstreamFetch(url, params);
      },
      fetchAll(requests: Array<{ url: string } & Record<string, unknown>>) {
        return requests.map((r) => self.executeUpstreamFetch(r.url, r));
      },
    };

    const PropertiesService = {
      getScriptProperties: () => self.makePropsApi(self.scriptProps),
      getUserProperties: () => self.makePropsApi(self.userProps),
    };

    const CacheService = {
      getScriptCache: () => self.makeCacheApi(),
      getUserCache: () => self.makeCacheApi(),
    };

    const Session = {
      getActiveUser: () => ({ getEmail: () => 'sim-user@example.com' }),
      getTemporaryActiveUserKey: () => 'sim-temp-user-key',
    };

    const Logger = {
      log: (...args: unknown[]) => {
        self.logs.push(args.map((a) => String(a)).join(' '));
      },
    };

    return {
      Utilities,
      HtmlService,
      ContentService,
      UrlFetchApp,
      PropertiesService,
      CacheService,
      Session,
      Logger,
      console: {
        log: (...args: unknown[]) => Logger.log(...args),
        warn: (...args: unknown[]) => Logger.log('[WARN]', ...args),
        error: (...args: unknown[]) => Logger.log('[ERROR]', ...args),
      },
      // Deliberately omit Node globals (`process`, `Buffer`, `require`, `__dirname`, `__filename`,
      // `fetch`, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `crypto`, `setTimeout`)
      // so the VM proves polyfills + bundle work inside bare GAS V8.
    };
  }

  /**
   * Executes a single top-level Apps Script invocation in a brand-new bare V8 VM context,
   * while sharing `PropertiesService` and `CacheService` across invocations (just like real GAS).
   */
  invoke<T = unknown>(fnName: string, ...args: unknown[]): T {
    if (!this.codeGsSource) {
      throw new Error('Code.gs source is empty — run npm run build:gas first');
    }
    const sandbox = this.createGasGlobals();
    (sandbox as Record<string, unknown>).globalThis = sandbox;
    const context = vm.createContext(sandbox);

    vm.runInContext(this.codeGsSource, context, { filename: 'gas/Code.gs' });

    const fn = context[fnName];
    if (typeof fn !== 'function') {
      throw new Error(`Global Apps Script function ${fnName} is not defined in Code.gs`);
    }

    const result = fn(...args);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      throw new Error(
        `GAS function ${fnName} returned a Promise! Real google.script.run / doGet / doPost cannot await Promises.`,
      );
    }
    return result as T;
  }

  /**
   * Simulates `google.script.run` round-trip serialization (JSON clone of return values
   * so any non-serializable object or Promise discrepancy is caught immediately).
   */
  invokeRpc<T = unknown>(fnName: string, ...args: unknown[]): T {
    const clonedArgs = args.map((a) => (a === undefined ? null : JSON.parse(JSON.stringify(a))));
    const result = this.invoke<unknown>(fnName, ...clonedArgs);
    return (result === undefined ? undefined : JSON.parse(JSON.stringify(result))) as T;
  }
}
