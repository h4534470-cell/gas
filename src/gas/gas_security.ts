// Pure-JS URL and SSRF guard for Google Apps Script (no node:dns / node:net)

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isIpv4Literal(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isIpv6Literal(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  return clean.includes(':') && /^[0-9a-fA-F:]+$/.test(clean);
}

export function isPrivateIp(ip: string): boolean {
  let normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized.startsWith('::ffff:')) {
    normalized = normalized.slice(7);
  }

  if (isIpv4Literal(normalized)) {
    const [a, b] = normalized.split('.').map(Number);
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  if (isIpv6Literal(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    if (normalized.startsWith('ff')) return true;
    return false;
  }

  return true;
}

export interface ValidateUrlOptions {
  allowedHosts?: string[];
  requireHttps?: boolean;
}

export async function validateExternalUrl(
  rawUrl: string,
  options: ValidateUrlOptions = {},
): Promise<URL> {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    throw new Error('無効なURL形式です');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URLの解析に失敗しました');
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['http:', 'https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error('許可されていないプロトコルです (http/https のみ)');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new Error('内部ホストまたはローカルアドレスへのアクセスは禁止されています');
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const isAllowed = options.allowedHosts.some(
      (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`),
    );
    if (!isAllowed) {
      throw new Error(`許可されていないホストです: ${hostname}`);
    }
  }

  if (isIpv4Literal(hostname) || isIpv6Literal(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error('プライベートIPアドレスへのアクセスは禁止されています');
    }
  }

  return parsed;
}

export function sanitizeSlug(input: string): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new Error('無効なスラッグです');
  }
  if (trimmed.includes('..') || trimmed.includes('\\') || /[\s<>"'`]/.test(trimmed)) {
    throw new Error('不正な文字が含まれています');
  }
  return trimmed;
}

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
