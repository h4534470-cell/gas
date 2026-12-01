// Pure-JS polyfills for Google Apps Script (V8 runtime)
// Loaded at the very top of Code.gs before any module evaluation.

(function installGasPolyfills(g: Record<string, any>) {
  // 1. Minimal global / process shim (reads ScriptProperties lazily where needed)
  if (typeof g.global === 'undefined') {
    g.global = g;
  }
  if (typeof g.process === 'undefined') {
    g.process = {
      env: {},
      version: 'v20.0.0',
      platform: 'gas',
      nextTick: function (fn: (...args: any[]) => void, ...args: any[]) {
        if (typeof fn === 'function') {
          try {
            fn(...args);
          } catch {
            // ignore
          }
        }
      },
    };
  }

  // 2. Timer & performance shims for V8 GAS (GAS has no async event loop)
  if (typeof g.setTimeout === 'undefined') {
    g.setTimeout = function (fn: (...args: any[]) => void, _ms?: number, ...args: any[]) {
      if (typeof fn === 'function') {
        try {
          fn(...args);
        } catch {
          // ignore
        }
      }
      return 0;
    };
  }
  if (typeof g.clearTimeout === 'undefined') {
    g.clearTimeout = function () {};
  }
  if (typeof g.setImmediate === 'undefined') {
    g.setImmediate = function (fn: (...args: any[]) => void, ...args: any[]) {
      if (typeof fn === 'function') {
        try {
          fn(...args);
        } catch {
          // ignore
        }
      }
      return 0;
    };
  }
  if (typeof g.clearImmediate === 'undefined') {
    g.clearImmediate = function () {};
  }
  if (typeof g.queueMicrotask === 'undefined') {
    g.queueMicrotask = function (fn: () => void) {
      if (typeof fn === 'function') fn();
    };
  }
  if (typeof g.performance === 'undefined') {
    const startMs = Date.now();
    g.performance = {
      now: () => Date.now() - startMs,
    };
  }

  // 3. Base64 atob / btoa
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

  function pureBytesToBase64(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const triplet = (a << 16) | (b << 8) | c;
      out += B64_CHARS.charAt((triplet >> 18) & 63);
      out += B64_CHARS.charAt((triplet >> 12) & 63);
      out += i + 1 < bytes.length ? B64_CHARS.charAt((triplet >> 6) & 63) : '=';
      out += i + 2 < bytes.length ? B64_CHARS.charAt(triplet & 63) : '=';
    }
    return out;
  }

  function pureBase64ToBytes(b64: string): Uint8Array {
    const clean = b64.replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padLen = clean.length % 4;
    const padded = padLen === 0 ? clean : clean + '='.repeat(4 - padLen);
    const rev = new Int16Array(128).fill(-1);
    for (let i = 0; i < 64; i++) {
      rev[B64_CHARS.charCodeAt(i)] = i;
    }
    let outLen = (padded.length / 4) * 3;
    if (padded.endsWith('==')) outLen -= 2;
    else if (padded.endsWith('=')) outLen -= 1;

    const out = new Uint8Array(Math.max(0, outLen));
    let ptr = 0;
    for (let i = 0; i < padded.length; i += 4) {
      const c1 = rev[padded.charCodeAt(i)] & 63;
      const c2 = rev[padded.charCodeAt(i + 1)] & 63;
      const c3Char = padded.charCodeAt(i + 2);
      const c4Char = padded.charCodeAt(i + 3);
      const c3 = c3Char === 61 ? 0 : rev[c3Char] & 63;
      const c4 = c4Char === 61 ? 0 : rev[c4Char] & 63;
      const triplet = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
      if (ptr < out.length) out[ptr++] = (triplet >> 16) & 0xff;
      if (c3Char !== 61 && ptr < out.length) out[ptr++] = (triplet >> 8) & 0xff;
      if (c4Char !== 61 && ptr < out.length) out[ptr++] = triplet & 0xff;
    }
    return out;
  }

  if (typeof g.btoa === 'undefined') {
    g.btoa = function (binStr: string): string {
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) {
        bytes[i] = binStr.charCodeAt(i) & 0xff;
      }
      return pureBytesToBase64(bytes);
    };
  }
  if (typeof g.atob === 'undefined') {
    g.atob = function (b64: string): string {
      const bytes = pureBase64ToBytes(b64);
      let s = '';
      for (let i = 0; i < bytes.length; i++) {
        s += String.fromCharCode(bytes[i]);
      }
      return s;
    };
  }

  // 4. TextEncoder / TextDecoder (UTF-8)
  function encodeUtf8(str: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i);
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
          out.push(
            0xf0 | (code >> 18),
            0x80 | ((code >> 12) & 0x3f),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f),
          );
        } else {
          out.push(0xef, 0xbf, 0xbd);
        }
      } else {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return new Uint8Array(out);
  }

  function decodeUtf8(bytes: Uint8Array): string {
    const chunks: string[] = [];
    let current = '';
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        current += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
        const b1 = bytes[i++];
        current += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        if (!(i === 3 && cp === 0xfeff)) {
          current += String.fromCharCode(cp);
        }
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        const cp =
          (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) -
          0x10000;
        current += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        current += '\ufffd';
      }
      if (current.length >= 8192) {
        chunks.push(current);
        current = '';
      }
    }
    if (current) chunks.push(current);
    return chunks.join('');
  }

  if (typeof g.TextEncoder === 'undefined') {
    g.TextEncoder = class TextEncoderPolyfill {
      encoding = 'utf-8';
      encode(input = ''): Uint8Array {
        return encodeUtf8(String(input));
      }
    };
  }

  if (typeof g.TextDecoder === 'undefined') {
    g.TextDecoder = class TextDecoderPolyfill {
      encoding: string;
      constructor(label = 'utf-8') {
        this.encoding = String(label).toLowerCase();
      }
      decode(input?: ArrayBufferView | ArrayBuffer): string {
        if (!input) return '';
        const view =
          input instanceof ArrayBuffer
            ? new Uint8Array(input)
            : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        if (this.encoding === 'latin1' || this.encoding === 'iso-8859-1' || this.encoding === 'ascii') {
          let out = '';
          for (let i = 0; i < view.length; i++) {
            out += String.fromCharCode(view[i]);
          }
          return out;
        }
        return decodeUtf8(view);
      }
    };
  }

  // 5. Buffer polyfill (Uint8Array subclass for cheerio/hitomi_resolver/missav_resolver/cache)
  if (typeof g.Buffer === 'undefined') {
    class GasBuffer extends Uint8Array {
      static isBuffer(obj: unknown): obj is GasBuffer {
        return obj instanceof Uint8Array;
      }

      static isEncoding(encoding: string): boolean {
        const enc = String(encoding || '').toLowerCase();
        return ['utf8', 'utf-8', 'hex', 'base64', 'base64url', 'ascii', 'latin1', 'binary'].includes(enc);
      }

      static compare(a: Uint8Array, b: Uint8Array): number {
        const len = Math.min(a.length, b.length);
        for (let i = 0; i < len; i++) {
          if (a[i] < b[i]) return -1;
          if (a[i] > b[i]) return 1;
        }
        if (a.length < b.length) return -1;
        if (a.length > b.length) return 1;
        return 0;
      }

      static alloc(size: number, fill: number | string = 0): GasBuffer {
        const b = new GasBuffer(Math.max(0, size | 0));
        if (typeof fill === 'number' && fill !== 0) {
          b.fill(fill & 0xff);
        } else if (typeof fill === 'string' && fill.length > 0) {
          const enc = GasBuffer.from(fill, 'utf8');
          for (let i = 0; i < b.length; i++) {
            b[i] = enc[i % enc.length];
          }
        }
        return b;
      }

      static allocUnsafe(size: number): GasBuffer {
        return new GasBuffer(Math.max(0, size | 0));
      }

      static byteLength(input: unknown, encoding = 'utf8'): number {
        if (typeof input === 'string') {
          return GasBuffer.from(input, encoding).byteLength;
        }
        if (input instanceof ArrayBuffer) return input.byteLength;
        if (ArrayBuffer.isView(input)) return input.byteLength;
        return 0;
      }

      static concat(list: ArrayLike<Uint8Array>, totalLength?: number): GasBuffer {
        let len = totalLength;
        if (len === undefined) {
          len = 0;
          for (let i = 0; i < list.length; i++) len += list[i].byteLength;
        }
        const out = new GasBuffer(len);
        let offset = 0;
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (offset >= len) break;
          const take = Math.min(item.byteLength, len - offset);
          out.set(item.subarray(0, take), offset);
          offset += take;
        }
        return out;
      }

      static from(input: any, encodingOrOffset?: any, length?: number): GasBuffer {
        if (typeof input === 'string') {
          const enc = String(encodingOrOffset || 'utf8').toLowerCase();
          if (enc === 'hex') {
            const clean = input.replace(/[^0-9a-fA-F]/g, '');
            const out = new GasBuffer(Math.floor(clean.length / 2));
            for (let i = 0; i < out.length; i++) {
              out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            }
            return out;
          }
          if (enc === 'base64' || enc === 'base64url') {
            const bytes = pureBase64ToBytes(input);
            return new GasBuffer(bytes);
          }
          if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
            const out = new GasBuffer(input.length);
            for (let i = 0; i < input.length; i++) {
              out[i] = input.charCodeAt(i) & 0xff;
            }
            return out;
          }
          return new GasBuffer(encodeUtf8(input));
        }

        if (input instanceof ArrayBuffer) {
          const off = typeof encodingOrOffset === 'number' ? encodingOrOffset : 0;
          const len = typeof length === 'number' ? length : input.byteLength - off;
          return new GasBuffer(new Uint8Array(input, off, len));
        }

        if (ArrayBuffer.isView(input)) {
          return new GasBuffer(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
        }

        if (Array.isArray(input)) {
          const out = new GasBuffer(input.length);
          for (let i = 0; i < input.length; i++) {
            // Convert GAS signed byte (-128..127) cleanly to unsigned byte (0..255)
            out[i] = input[i] & 0xff;
          }
          return out;
        }

        if (typeof input === 'number') {
          return new GasBuffer(input);
        }

        return new GasBuffer(0);
      }

      override subarray(start?: number, end?: number): GasBuffer {
        const s = super.subarray(start, end);
        return new GasBuffer(s.buffer, s.byteOffset, s.byteLength);
      }

      override slice(start?: number, end?: number): GasBuffer {
        const s = super.slice(start, end);
        return new GasBuffer(s);
      }

      readUInt16BE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getUint16(offset, false);
      }

      readUInt16LE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getUint16(offset, true);
      }

      readInt32BE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getInt32(offset, false);
      }

      readInt32LE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getInt32(offset, true);
      }

      readUInt32BE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getUint32(offset, false);
      }

      readUInt32LE(offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        return view.getUint32(offset, true);
      }

      readBigUInt64BE(offset = 0): bigint {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        const hi = view.getUint32(offset, false);
        const lo = view.getUint32(offset + 4, false);
        if (typeof BigInt === 'function') {
          return BigInt(hi) * BigInt(4294967296) + BigInt(lo);
        }
        return (hi * 4294967296 + lo) as unknown as bigint;
      }

      writeUInt8(value: number, offset = 0): number {
        this[offset] = value & 0xff;
        return offset + 1;
      }

      writeUInt16BE(value: number, offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        view.setUint16(offset, value & 0xffff, false);
        return offset + 2;
      }

      writeUInt32BE(value: number, offset = 0): number {
        const view = new DataView(this.buffer, this.byteOffset, this.byteLength);
        view.setUint32(offset, value >>> 0, false);
        return offset + 4;
      }

      write(str: string, offset = 0, length?: number, encoding = 'utf8'): number {
        const encoded = GasBuffer.from(str, encoding);
        const maxLen = Math.min(encoded.length, length ?? (this.length - offset), this.length - offset);
        if (maxLen > 0) {
          this.set(encoded.subarray(0, maxLen), offset);
        }
        return Math.max(0, maxLen);
      }

      copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
        const slice = this.subarray(sourceStart, Math.min(sourceEnd, this.length));
        const count = Math.min(slice.length, target.length - targetStart);
        if (count > 0) target.set(slice.subarray(0, count), targetStart);
        return Math.max(0, count);
      }

      equals(other: Uint8Array): boolean {
        if (!other || this.length !== other.length) return false;
        for (let i = 0; i < this.length; i++) {
          if (this[i] !== other[i]) return false;
        }
        return true;
      }

      override indexOf(value: string | number | Uint8Array, byteOffset = 0): number {
        const start = byteOffset < 0 ? Math.max(0, this.length + byteOffset) : byteOffset;
        if (typeof value === 'number') {
          return super.indexOf(value & 0xff, start);
        }
        const needle = typeof value === 'string' ? GasBuffer.from(value, 'utf8') : value;
        if (needle.length === 0) return Math.min(start, this.length);
        for (let i = start; i <= this.length - needle.length; i++) {
          let matched = true;
          for (let j = 0; j < needle.length; j++) {
            if (this[i + j] !== needle[j]) {
              matched = false;
              break;
            }
          }
          if (matched) return i;
        }
        return -1;
      }

      override includes(value: string | number | Uint8Array, byteOffset = 0): boolean {
        return this.indexOf(value, byteOffset) !== -1;
      }

      toJSON(): { type: 'Buffer'; data: number[] } {
        return { type: 'Buffer', data: Array.from(this) };
      }

      override toString(encoding = 'utf8', start = 0, end = this.length): string {
        const slice = start === 0 && end === this.length ? this : this.subarray(start, end);
        const enc = String(encoding || 'utf8').toLowerCase();
        if (enc === 'hex') {
          let hex = '';
          for (let i = 0; i < slice.length; i++) {
            hex += slice[i].toString(16).padStart(2, '0');
          }
          return hex;
        }
        if (enc === 'base64') {
          return pureBytesToBase64(slice);
        }
        if (enc === 'base64url') {
          return pureBytesToBase64(slice)
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
        }
        if (enc === 'ascii' || enc === 'latin1' || enc === 'binary') {
          let s = '';
          for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
          return s;
        }
        return decodeUtf8(slice);
      }
    }

    g.Buffer = GasBuffer;
  }

  // 6. URLSearchParams polyfill
  if (typeof g.URLSearchParams === 'undefined') {
    class GasURLSearchParams {
      private pairs: Array<[string, string]> = [];

      constructor(init?: string | Record<string, string> | Array<[string, string]> | GasURLSearchParams) {
        if (!init) return;
        if (typeof init === 'string') {
          const clean = init.startsWith('?') ? init.slice(1) : init;
          if (!clean) return;
          for (const part of clean.split('&')) {
            if (!part) continue;
            const eq = part.indexOf('=');
            const rawK = eq >= 0 ? part.slice(0, eq) : part;
            const rawV = eq >= 0 ? part.slice(eq + 1) : '';
            const k = this.decodeComp(rawK);
            const v = this.decodeComp(rawV);
            this.pairs.push([k, v]);
          }
        } else if (init instanceof GasURLSearchParams) {
          this.pairs = init.pairs.map(([k, v]) => [k, v]);
        } else if (Array.isArray(init)) {
          for (const entry of init) {
            if (Array.isArray(entry) && entry.length >= 2) {
              this.pairs.push([String(entry[0]), String(entry[1])]);
            }
          }
        } else if (typeof init === 'object') {
          for (const k of Object.keys(init)) {
            this.pairs.push([k, String((init as Record<string, string>)[k])]);
          }
        }
      }

      private decodeComp(s: string): string {
        try {
          return decodeURIComponent(s.replace(/\+/g, ' '));
        } catch {
          return s.replace(/\+/g, ' ');
        }
      }

      private encodeComp(s: string): string {
        return encodeURIComponent(s)
          .replace(/%20/g, '+')
          .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      }

      append(name: string, value: string): void {
        this.pairs.push([String(name), String(value)]);
      }

      set(name: string, value: string): void {
        const key = String(name);
        const val = String(value);
        let replaced = false;
        const next: Array<[string, string]> = [];
        for (const [k, v] of this.pairs) {
          if (k === key) {
            if (!replaced) {
              next.push([key, val]);
              replaced = true;
            }
          } else {
            next.push([k, v]);
          }
        }
        if (!replaced) next.push([key, val]);
        this.pairs = next;
      }

      get(name: string): string | null {
        const key = String(name);
        for (const [k, v] of this.pairs) {
          if (k === key) return v;
        }
        return null;
      }

      getAll(name: string): string[] {
        const key = String(name);
        return this.pairs.filter(([k]) => k === key).map(([, v]) => v);
      }

      has(name: string): boolean {
        const key = String(name);
        return this.pairs.some(([k]) => k === key);
      }

      delete(name: string): void {
        const key = String(name);
        this.pairs = this.pairs.filter(([k]) => k !== key);
      }

      forEach(cb: (value: string, key: string, parent: this) => void): void {
        for (const [k, v] of this.pairs) {
          cb(v, k, this);
        }
      }

      entries(): IterableIterator<[string, string]> {
        return this.pairs.slice()[Symbol.iterator]();
      }

      [Symbol.iterator](): IterableIterator<[string, string]> {
        return this.entries();
      }

      toString(): string {
        return this.pairs.map(([k, v]) => `${this.encodeComp(k)}=${this.encodeComp(v)}`).join('&');
      }
    }

    g.URLSearchParams = GasURLSearchParams;
  }

  // 7. WHATWG-style URL polyfill
  if (typeof g.URL === 'undefined') {
    function normalizePathSegments(path: string): string {
      const leadingSlash = path.startsWith('/');
      const trailingSlash = path.length > 1 && path.endsWith('/');
      const parts = path.split('/');
      const stack: string[] = [];
      for (const seg of parts) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
          stack.pop();
        } else {
          stack.push(seg);
        }
      }
      let out = (leadingSlash ? '/' : '') + stack.join('/');
      if (trailingSlash && !out.endsWith('/')) out += '/';
      return out || '/';
    }

    class GasURL {
      protocol: string;
      hostname: string;
      port: string;
      private _pathname: string;
      private _searchParams: any;
      hash: string;

      constructor(rawInput: string, base?: string | GasURL) {
        let input = String(rawInput ?? '').trim();
        if (!input && !base) {
          throw new TypeError('Invalid URL');
        }

        const opaqueSchemeMatch = input.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(?!\/\/)([\s\S]*)$/);
        if (opaqueSchemeMatch) {
          this.protocol = `${opaqueSchemeMatch[1].toLowerCase()}:`;
          this.hostname = '';
          this.port = '';
          this._pathname = opaqueSchemeMatch[2] || '';
          this._searchParams = new g.URLSearchParams('');
          this.hash = '';
          return;
        }

        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input);
        if (!hasScheme && base) {
          const baseUrl = base instanceof GasURL ? base : new GasURL(String(base));
          if (input.startsWith('//')) {
            input = `${baseUrl.protocol}${input}`;
          } else if (input.startsWith('/')) {
            input = `${baseUrl.origin}${input}`;
          } else if (input.startsWith('?')) {
            input = `${baseUrl.origin}${baseUrl.pathname}${input}`;
          } else if (input.startsWith('#')) {
            input = `${baseUrl.origin}${baseUrl.pathname}${baseUrl.search}${input}`;
          } else {
            const baseDir = baseUrl.pathname.replace(/[^/]*$/, '');
            input = `${baseUrl.origin}${normalizePathSegments(`${baseDir}${input}`)}`;
          }
        }

        const match = input.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/);
        if (!match) {
          throw new TypeError(`Invalid URL: ${rawInput}`);
        }

        this.protocol = match[1].toLowerCase();
        const authority = match[2];
        const atIdx = authority.lastIndexOf('@');
        const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
        if (!hostPort) {
          throw new TypeError(`Invalid URL host: ${rawInput}`);
        }

        if (hostPort.startsWith('[')) {
          const closeIdx = hostPort.indexOf(']');
          if (closeIdx < 0) throw new TypeError(`Invalid IPv6 host: ${rawInput}`);
          this.hostname = hostPort.slice(0, closeIdx + 1).toLowerCase();
          const rest = hostPort.slice(closeIdx + 1);
          this.port = rest.startsWith(':') ? rest.slice(1) : '';
        } else {
          const colonIdx = hostPort.lastIndexOf(':');
          if (colonIdx >= 0) {
            this.hostname = hostPort.slice(0, colonIdx).toLowerCase();
            this.port = hostPort.slice(colonIdx + 1);
          } else {
            this.hostname = hostPort.toLowerCase();
            this.port = '';
          }
        }

        if (
          (this.protocol === 'http:' && this.port === '80') ||
          (this.protocol === 'https:' && this.port === '443')
        ) {
          this.port = '';
        }

        if (!this.hostname) {
          throw new TypeError(`Invalid URL hostname: ${rawInput}`);
        }

        const rawPath = match[3] || '/';
        this._pathname = normalizePathSegments(rawPath.startsWith('/') ? rawPath : `/${rawPath}`);
        this._searchParams = new g.URLSearchParams(match[4] || '');
        this.hash = match[5] || '';
      }

      get host(): string {
        return this.port ? `${this.hostname}:${this.port}` : this.hostname;
      }

      get origin(): string {
        if (!this.hostname) return 'null';
        return `${this.protocol}//${this.host}`;
      }

      get pathname(): string {
        return this._pathname;
      }

      set pathname(val: string) {
        const s = String(val || '/');
        this._pathname = this.hostname
          ? normalizePathSegments(s.startsWith('/') ? s : `/${s}`)
          : s;
      }

      get searchParams(): any {
        return this._searchParams;
      }

      get search(): string {
        const s = this._searchParams.toString();
        return s ? `?${s}` : '';
      }

      set search(val: string) {
        this._searchParams = new g.URLSearchParams(String(val || ''));
      }

      get href(): string {
        if (!this.hostname) {
          return `${this.protocol}${this._pathname}${this.search}${this.hash}`;
        }
        return `${this.origin}${this._pathname}${this.search}${this.hash}`;
      }

      toString(): string {
        return this.href;
      }

      toJSON(): string {
        return this.href;
      }
    }

    g.URL = GasURL;
  }

  // 8. AbortController / AbortSignal minimal polyfill
  if (typeof g.AbortSignal === 'undefined') {
    g.AbortSignal = {
      timeout(_ms: number) {
        return { aborted: false };
      },
    };
  } else if (typeof g.AbortSignal.timeout !== 'function') {
    g.AbortSignal.timeout = function () {
      return { aborted: false };
    };
  }

  if (typeof g.AbortController === 'undefined') {
    g.AbortController = class GasAbortController {
      signal = { aborted: false };
      abort() {
        this.signal.aborted = true;
      }
    };
  }

  // 9. globalThis.fetch backed by UrlFetchApp (used by missav_resolver & generic fetches)
  if (typeof g.fetch === 'undefined') {
    const FORBIDDEN_HDRS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding']);
    const BLOCKED_FETCH_HOSTS = new Set([
      'localhost',
      'localhost.localdomain',
      'ip6-localhost',
      'ip6-loopback',
      'metadata.google.internal',
      'metadata',
    ]);

    function isBlockedFetchTarget(rawUrl: string): boolean {
      try {
        const u = new g.URL(rawUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
        const h = String(u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
        if (!h || BLOCKED_FETCH_HOSTS.has(h) || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) {
          return true;
        }
        if (h === '::' || h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) {
          return true;
        }
        const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (m) {
          const [a, b] = [Number(m[1]), Number(m[2])];
          if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
          if (a === 100 && b >= 64 && b <= 127) return true;
          if (a === 169 && b === 254) return true;
          if (a === 172 && b >= 16 && b <= 31) return true;
          if (a === 192 && b === 168) return true;
        }
        return false;
      } catch {
        return true;
      }
    }

    function extractInitHeaders(rawHeaders: unknown): { headers: Record<string, string>; contentType?: string } {
      const hdrs: Record<string, string> = {};
      let contentType: string | undefined;
      const pushPair = (k: string, v: string) => {
        const lk = k.toLowerCase();
        if (FORBIDDEN_HDRS.has(lk)) return;
        if (lk === 'content-type') {
          contentType = v;
          return;
        }
        hdrs[k] = v;
      };
      if (!rawHeaders) return { headers: hdrs, contentType };
      if (typeof (rawHeaders as { forEach?: unknown }).forEach === 'function') {
        (rawHeaders as { forEach: (cb: (v: string, k: string) => void) => void }).forEach((v, k) => {
          pushPair(String(k), String(v));
        });
      } else if (Array.isArray(rawHeaders)) {
        for (const pair of rawHeaders) {
          if (Array.isArray(pair) && pair.length >= 2) {
            pushPair(String(pair[0]), String(pair[1]));
          }
        }
      } else if (typeof rawHeaders === 'object') {
        for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
          if (typeof k === 'string' && typeof v === 'string') {
            pushPair(k, v);
          }
        }
      }
      return { headers: hdrs, contentType };
    }

    g.fetch = function gasFetchPolyfill(
      url: string | { href?: string; toString(): string },
      init: {
        method?: string;
        headers?: Record<string, string> | Array<[string, string]>;
        body?: string | Uint8Array;
        redirect?: 'follow' | 'manual' | 'error';
      } = {},
    ) {
      let currentUrl = typeof url === 'string' ? url : url.toString();
      let reqMethod = (init.method || 'GET').toLowerCase();
      const { headers: baseHdrs, contentType } = extractInitHeaders(init.headers);
      let reqPayload: unknown = init.body !== undefined && init.body !== null ? init.body : undefined;
      if (reqPayload instanceof Uint8Array) {
        reqPayload = Array.from(reqPayload, (b) => (b > 127 ? b - 256 : b));
      }

      const maxHops = init.redirect === 'manual' || init.redirect === 'error' ? 0 : 5;
      let finalRes: any = null;
      let finalStatus = 502;
      let finalHeaders = new Map<string, string>();
      let finalSetCookies: string[] = [];

      for (let hop = 0; hop <= maxHops; hop++) {
        if (isBlockedFetchTarget(currentUrl)) {
          throw new Error(`Blocked unsafe URL in fetch: ${currentUrl}`);
        }
        const fetchOpts: Record<string, any> = {
          method: reqMethod,
          headers: { ...baseHdrs },
          muteHttpExceptions: true,
          followRedirects: false,
        };
        if (contentType) {
          fetchOpts.contentType = contentType;
        }
        if (reqPayload !== undefined && reqMethod !== 'get' && reqMethod !== 'head') {
          fetchOpts.payload = reqPayload;
        }

        const res = g.UrlFetchApp.fetch(currentUrl, fetchOpts);
        const status: number = res.getResponseCode();
        const allHeaders: Record<string, string | string[]> =
          typeof res.getAllHeaders === 'function' ? res.getAllHeaders() : res.getHeaders();

        const headerLookup = new Map<string, string>();
        const setCookies: string[] = [];
        for (const [k, v] of Object.entries(allHeaders || {})) {
          const lk = k.toLowerCase();
          if (lk === 'set-cookie') {
            if (Array.isArray(v)) {
              for (const item of v) setCookies.push(String(item));
            } else {
              setCookies.push(String(v));
            }
          }
          headerLookup.set(lk, Array.isArray(v) ? v.join(', ') : String(v));
        }

        finalRes = res;
        finalStatus = status;
        finalHeaders = headerLookup;
        finalSetCookies = setCookies;

        if ([301, 302, 303, 307, 308].includes(status)) {
          if (init.redirect === 'error') {
            throw new Error(`Unexpected redirect (${status}) for ${currentUrl}`);
          }
          if (init.redirect !== 'manual' && hop < maxHops) {
            const loc = headerLookup.get('location');
            if (loc) {
              currentUrl = new g.URL(loc, currentUrl).toString();
              if ([301, 302, 303].includes(status)) {
                reqMethod = 'get';
                reqPayload = undefined;
              }
              continue;
            }
          }
        }
        break;
      }

      let cachedText: string | null = null;
      let cachedUint8: any = null;

      const readUint8 = () => {
        if (cachedUint8) return cachedUint8;
        const bytes = finalRes.getContent();
        cachedUint8 = g.Buffer.from(bytes);
        return cachedUint8;
      };

      const readText = (): string => {
        if (cachedText !== null) return cachedText;
        if (!cachedUint8 && typeof finalRes.getContentText === 'function') {
          const text = String(finalRes.getContentText('UTF-8') ?? '');
          cachedText = text;
          return text;
        }
        const text = String(readUint8().toString('utf8') ?? '');
        cachedText = text;
        return text;
      };

      const makeRespObj = (): any => ({
        ok: finalStatus >= 200 && finalStatus < 300,
        status: finalStatus,
        statusText: finalStatus >= 200 && finalStatus < 300 ? 'OK' : `HTTP ${finalStatus}`,
        url: currentUrl,
        headers: {
          get(name: string): string | null {
            return finalHeaders.get(String(name).toLowerCase()) ?? null;
          },
          has(name: string): boolean {
            return finalHeaders.has(String(name).toLowerCase());
          },
          entries(): IterableIterator<[string, string]> {
            return finalHeaders.entries();
          },
          forEach(cb: (value: string, key: string) => void): void {
            finalHeaders.forEach((v, k) => cb(v, k));
          },
          getSetCookie(): string[] {
            return [...finalSetCookies];
          },
        },
        clone(): any {
          return makeRespObj();
        },
        arrayBuffer(): ArrayBuffer {
          const u = readUint8();
          return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
        },
        text(): string {
          return readText();
        },
        json(): any {
          return JSON.parse(readText());
        },
      });

      return makeRespObj();
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (Function('return this')() as Record<string, any>));
