// Pure-JS + GAS Utilities crypto shim for `node:crypto` compatibility in Google Apps Script V8

function utf8ToBytes(input: string | Uint8Array): Uint8Array {
  if (typeof input !== 'string') return input;
  return new TextEncoder().encode(input);
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

// Pure-JS SHA-256 implementation (avoids 10,000+ Java bridge calls during PBKDF2 in GAS)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(data, 0);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

// Pure-JS SHA-1 implementation (used for Recombee HMAC-SHA1)
function rotl32(n: number, bits: number): number {
  return ((n << bits) | (n >>> (32 - bits))) >>> 0;
}

export function sha1Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(data, 0);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

export function hmacBytes(
  algo: 'sha256' | 'sha1',
  keyInput: Uint8Array | string,
  msgInput: Uint8Array | string,
): Uint8Array {
  const hashFn = algo === 'sha1' ? sha1Bytes : sha256Bytes;
  let key = utf8ToBytes(keyInput);
  if (key.length > 64) {
    key = hashFn(key);
  }
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  ipad.fill(0x36);
  opad.fill(0x5c);
  for (let i = 0; i < key.length; i++) {
    ipad[i] ^= key[i];
    opad[i] ^= key[i];
  }
  const msg = utf8ToBytes(msgInput);
  const innerInput = new Uint8Array(64 + msg.length);
  innerInput.set(ipad, 0);
  innerInput.set(msg, 64);
  const innerHash = hashFn(innerInput);

  const outerInput = new Uint8Array(64 + innerHash.length);
  outerInput.set(opad, 0);
  outerInput.set(innerHash, 64);
  return hashFn(outerInput);
}

export function pbkdf2Sync(
  password: string | Uint8Array,
  salt: string | Uint8Array,
  iterations: number,
  keylen: number,
  digest: string,
): Buffer {
  if (digest !== 'sha256') {
    throw new Error(`Unsupported PBKDF2 digest in GAS: ${digest}`);
  }
  const pwBytes = utf8ToBytes(password);
  const saltBytes = utf8ToBytes(salt);
  const dkLen = keylen;
  const hLen = 32;
  const blocks = Math.ceil(dkLen / hLen);
  const out = new Uint8Array(blocks * hLen);

  // Precompute normalized HMAC key once to keep 10,000 iterations very fast (~10ms in V8)
  const key = pwBytes.length > 64 ? sha256Bytes(pwBytes) : pwBytes;
  const ipad = new Uint8Array(64).fill(0x36);
  const opad = new Uint8Array(64).fill(0x5c);
  for (let i = 0; i < key.length; i++) {
    ipad[i] ^= key[i];
    opad[i] ^= key[i];
  }
  const innerBuf = new Uint8Array(64 + hLen);
  innerBuf.set(ipad, 0);
  const outerBuf = new Uint8Array(64 + hLen);
  outerBuf.set(opad, 0);

  const hmacFast32 = (u: Uint8Array): Uint8Array => {
    innerBuf.set(u, 64);
    outerBuf.set(sha256Bytes(innerBuf), 64);
    return sha256Bytes(outerBuf);
  };

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
    const firstInput = new Uint8Array(saltBytes.length + 4);
    firstInput.set(saltBytes, 0);
    const view = new DataView(firstInput.buffer);
    view.setUint32(saltBytes.length, blockIdx, false);

    let u = hmacBytes('sha256', key, firstInput);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter++) {
      u = hmacFast32(u);
      for (let j = 0; j < hLen; j++) {
        t[j] ^= u[j];
      }
    }
    out.set(t, (blockIdx - 1) * hLen);
  }

  return Buffer.from(out.subarray(0, dkLen));
}

export function randomBytes(size: number): Buffer {
  const out = Buffer.alloc(size);
  const g = globalThis as any;
  if (g.Utilities && typeof g.Utilities.getUuid === 'function') {
    let idx = 0;
    while (idx < size) {
      const hex = String(g.Utilities.getUuid()).replace(/-/g, '');
      const seed = sha256Bytes(utf8ToBytes(`${hex}:${Date.now()}:${idx}`));
      const take = Math.min(seed.length, size - idx);
      out.set(seed.subarray(0, take), idx);
      idx += take;
    }
    return out;
  }
  for (let i = 0; i < size; i++) {
    out[i] = Math.floor(Math.random() * 256) & 0xff;
  }
  return out;
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function formatDigest(bytes: Uint8Array, encoding?: string): any {
  if (!encoding) return Buffer.from(bytes);
  if (encoding === 'hex') return toHex(bytes);
  if (encoding === 'base64url') return toBase64Url(bytes);
  if (encoding === 'base64') return Buffer.from(bytes).toString('base64');
  return Buffer.from(bytes).toString(encoding as any);
}

export function createHash(algorithm: string) {
  const algo = algorithm.toLowerCase();
  const chunks: Uint8Array[] = [];
  return {
    update(data: string | Uint8Array, _inputEncoding?: string) {
      chunks.push(utf8ToBytes(data));
      return this;
    },
    digest(encoding?: string) {
      const merged = Buffer.concat(chunks);
      const bytes = algo === 'sha1' ? sha1Bytes(merged) : sha256Bytes(merged);
      return formatDigest(bytes, encoding);
    },
  };
}

export function createHmac(algorithm: string, key: string | Uint8Array) {
  const algo = algorithm.toLowerCase() === 'sha1' ? 'sha1' : 'sha256';
  const chunks: Uint8Array[] = [];
  return {
    update(data: string | Uint8Array) {
      chunks.push(utf8ToBytes(data));
      return this;
    },
    digest(encoding?: string) {
      const merged = Buffer.concat(chunks);
      const bytes = hmacBytes(algo, key, merged);
      return formatDigest(bytes, encoding);
    },
  };
}

export default {
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  timingSafeEqual,
};
