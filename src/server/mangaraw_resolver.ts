import type {
  MangaCardItem,
  MangaDetail,
  MangarawChapter,
  MangarawGenre,
  MangarawMangaInfo,
  PaginationInfo,
} from '../types.ts';
import {
  attachBase64Thumbnails,
  bridgeFetchBinary,
  DEFAULT_USER_AGENT,
  fetchImageAsBase64,
  fetchImagesAsBase64Batch,
} from './fetcher.ts';
import { validateExternalUrl } from './security.ts';
import { MemoryLruCache } from './cache.ts';

const MANGARAW_API_ORIGIN = 'https://api.mangarw.com';
const MANGARAW_SITE_REFERER = 'https://mangaraw.co.uk/';

const VALID_SORTS = new Set(['latest', 'views_day', 'views_week', 'views_month']);

const mangarawGenreCache = new MemoryLruCache<MangarawGenre[]>({
  maxEntries: 8,
  maxTotalBytes: 1024 * 1024,
  maxSingleEntryBytes: 512 * 1024,
});

interface ApiGenreItem {
  id?: number;
  name?: string;
  mangaCount?: number;
}

interface ApiMangaListItem {
  id?: number;
  title?: string;
  image?: string | null;
  status?: string;
  updatedAt?: string;
  latestChapter?: {
    id?: number;
    title?: string;
  } | null;
}

interface ApiBrowseResponse {
  data?: ApiMangaListItem[];
  pagination?: {
    page?: number;
    hasMore?: boolean;
  };
}

interface ApiSearchResponse {
  data?: ApiMangaListItem[];
}

interface ApiGenresResponse {
  data?: ApiGenreItem[];
}

interface ApiMangaDetailResponse {
  data?: {
    id?: number;
    title?: string;
    alternative?: string;
    description?: string;
    image?: string | null;
    status?: string;
    genres?: Array<{ id?: number; name?: string }>;
    chapterCount?: number;
  };
}

interface ApiChaptersResponse {
  data?: Array<{
    id?: number;
    title?: string;
    index?: number;
    createdAt?: string;
  }>;
}

type ChapterContentBlock =
  | {
      type: 'selfhosted';
      data?: {
        from?: number;
        to?: number;
        url?: string;
      };
    }
  | {
      type: 'hotlink';
      data?: string[];
    }
  | {
      type: 'external';
      data?: string[];
    };

interface ApiChapterDetailResponse {
  data?: {
    id?: number;
    title?: string;
    mangaId?: number;
    manga?: {
      id?: number;
      title?: string;
      image?: string | null;
    };
    storageUrl?: string;
    content?: ChapterContentBlock[];
  };
}

function formatIsoDate(raw?: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function fetchMangarawApiJson<T>(pathAndQuery: string): Promise<T> {
  const targetUrl = `${MANGARAW_API_ORIGIN}${pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`}`;
  const validated = await validateExternalUrl(targetUrl, {
    allowedHosts: ['api.mangarw.com'],
    requireHttps: true,
  });

  const res = await bridgeFetchBinary(
    validated.toString(),
    {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json',
      Origin: 'https://mangaraw.co.uk',
      Referer: MANGARAW_SITE_REFERER,
    },
    { timeoutSec: 15, maxBytes: 8 * 1024 * 1024 },
  );

  if (!res.ok) {
    let msg = `MangaRaw API エラー (HTTP ${res.status})`;
    try {
      const errJson = JSON.parse(res.buffer.toString('utf8')) as {
        error?: { message?: string };
      };
      if (errJson?.error?.message) {
        msg = `${msg}: ${errJson.error.message}`;
      }
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }

  return JSON.parse(res.buffer.toString('utf8')) as T;
}

function mapMangaListItems(items: ApiMangaListItem[]): MangaCardItem[] {
  const out: MangaCardItem[] = [];
  for (const item of items) {
    if (typeof item.id !== 'number' || !item.title) continue;
    const rawThumb = typeof item.image === 'string' ? item.image.trim() : '';
    out.push({
      id: String(item.id),
      title: item.title,
      thumbnail: rawThumb,
      url: `https://mangaraw.co.uk/manga/${item.id}`,
      label: item.latestChapter?.title || undefined,
      date: formatIsoDate(item.updatedAt) || undefined,
    });
  }
  return out;
}

export async function fetchMangarawGenres(forceRefresh = false): Promise<MangarawGenre[]> {
  const existing = mangarawGenreCache.get('genres');
  if (!forceRefresh && existing?.fresh) {
    return existing.value;
  }

  try {
    return await mangarawGenreCache.coalesce('genres', async () => {
      const json = await fetchMangarawApiJson<ApiGenresResponse>('/api/v1/genres/?sort=name');
      const raw = Array.isArray(json.data) ? json.data : [];
      const parsed = raw
        .filter((g): g is { id: number; name: string; mangaCount?: number } =>
          typeof g.id === 'number' && typeof g.name === 'string' && g.name.trim().length > 0,
        )
        .map((g) => ({
          id: g.id,
          name: g.name.trim(),
          mangaCount: typeof g.mangaCount === 'number' ? g.mangaCount : undefined,
        }));
      if (parsed.length > 0) {
        mangarawGenreCache.set('genres', parsed, 30 * 60 * 1000, 4 * 60 * 60 * 1000);
      }
      return parsed;
    });
  } catch (err) {
    if (existing) return existing.value;
    throw err;
  }
}

export async function browseMangaraw(opts: {
  sort?: string;
  genre?: string;
  q?: string;
  page?: number;
}): Promise<{
  items: MangaCardItem[];
  pagination: PaginationInfo;
}> {
  const q = (opts.q ?? '').trim();
  const page = Math.max(1, opts.page ?? 1);

  if (q) {
    if (q.length < 2) {
      throw new Error('MangaRaw の検索キーワードは2文字以上で入力してください');
    }
    const json = await fetchMangarawApiJson<ApiSearchResponse>(
      `/api/v1/search/?keyword=${encodeURIComponent(q)}`,
    );
    const mapped = mapMangaListItems(Array.isArray(json.data) ? json.data : []);
    const itemsWithB64 = await attachBase64Thumbnails(mapped, 8, MANGARAW_SITE_REFERER);
    return {
      items: itemsWithB64,
      pagination: {
        currentPage: 1,
        hasNext: false,
        hasPrev: false,
      },
    };
  }

  const sort = VALID_SORTS.has(opts.sort ?? '') ? (opts.sort as string) : 'latest';
  const params = new URLSearchParams({
    page: String(page),
    limit: '24',
    sort,
  });

  const genreRaw = (opts.genre ?? '').trim();
  if (genreRaw && /^\d+(?:,\d+)*$/.test(genreRaw)) {
    params.set('genres', genreRaw);
  }

  const json = await fetchMangarawApiJson<ApiBrowseResponse>(
    `/api/v1/browse/?${params.toString()}`,
  );
  const mapped = mapMangaListItems(Array.isArray(json.data) ? json.data : []);
  const itemsWithB64 = await attachBase64Thumbnails(mapped, 8, MANGARAW_SITE_REFERER);

  return {
    items: itemsWithB64,
    pagination: {
      currentPage: page,
      hasNext: Boolean(json.pagination?.hasMore),
      hasPrev: page > 1,
    },
  };
}

export async function fetchMangarawMangaInfo(mangaIdRaw: string): Promise<MangarawMangaInfo> {
  const cleanId = mangaIdRaw.trim();
  if (!/^\d+$/.test(cleanId)) {
    throw new Error('無効な作品IDです');
  }

  const [detailRes, chaptersRes] = await Promise.all([
    fetchMangarawApiJson<ApiMangaDetailResponse>(`/api/v1/manga/${cleanId}`),
    fetchMangarawApiJson<ApiChaptersResponse>(`/api/v1/manga/${cleanId}/chapters?order=desc`),
  ]);

  const data = detailRes.data;
  if (!data || typeof data.id !== 'number') {
    throw new Error('作品詳細を取得できませんでした');
  }

  let thumbnail = typeof data.image === 'string' ? data.image.trim() : '';
  if (thumbnail) {
    const b64 = await fetchImageAsBase64(thumbnail, MANGARAW_SITE_REFERER);
    if (b64) thumbnail = b64;
  }

  const genres: MangarawGenre[] = Array.isArray(data.genres)
    ? data.genres
        .filter(
          (g): g is { id: number; name: string } =>
            typeof g.id === 'number' && typeof g.name === 'string',
        )
        .map((g) => ({ id: g.id, name: g.name }))
    : [];

  const chapters: MangarawChapter[] = Array.isArray(chaptersRes.data)
    ? chaptersRes.data
        .filter(
          (c): c is { id: number; title?: string; index?: number; createdAt?: string } =>
            typeof c.id === 'number',
        )
        .map((c) => ({
          id: c.id,
          title: c.title?.trim() || `第${c.index ?? c.id}話`,
          index: typeof c.index === 'number' ? c.index : undefined,
          createdAt: formatIsoDate(c.createdAt) || undefined,
        }))
    : [];

  return {
    id: data.id,
    title: data.title || `Manga #${data.id}`,
    alternative: data.alternative?.trim() || undefined,
    description: data.description?.trim() || undefined,
    thumbnail,
    status: data.status?.trim() || undefined,
    genres,
    chapterCount: typeof data.chapterCount === 'number' ? data.chapterCount : chapters.length,
    chapters,
  };
}

function normalizeImageUrl(raw: string, storageUrl: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice(7)}`;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (storageUrl) {
    const base = storageUrl.replace(/\/+$/, '');
    const rel = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return `${base}${rel}`;
  }
  return '';
}

function resolveChapterPageUrls(
  blocks: ChapterContentBlock[],
  storageUrl: string,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  const pushUrl = (candidate: string) => {
    if (!candidate.startsWith('https://')) return;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      urls.push(candidate);
    }
  };

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'selfhosted' && block.data) {
      const from = Number.isFinite(block.data.from) ? (block.data.from as number) : 0;
      const to = Number.isFinite(block.data.to) ? (block.data.to as number) : -1;
      const tpl = typeof block.data.url === 'string' ? block.data.url : '';
      if (!tpl || to < from || to - from > 500) continue;
      for (let page = from; page <= to; page++) {
        const path = tpl.replace('{page}', String(page));
        pushUrl(normalizeImageUrl(path, storageUrl));
      }
    } else if (block.type === 'hotlink' && Array.isArray(block.data)) {
      for (const rawUrl of block.data) {
        if (typeof rawUrl === 'string') {
          pushUrl(normalizeImageUrl(rawUrl, ''));
        }
      }
    } else if (block.type === 'external' && Array.isArray(block.data)) {
      for (const relPath of block.data) {
        if (typeof relPath === 'string') {
          pushUrl(normalizeImageUrl(relPath, storageUrl));
        }
      }
    }
  }

  return urls;
}

export async function fetchMangarawChapterDetail(
  chapterIdRaw: string,
): Promise<MangaDetail> {
  const cleanId = chapterIdRaw.trim();
  if (!/^\d+$/.test(cleanId)) {
    throw new Error('無効なチャプターIDです');
  }

  const json = await fetchMangarawApiJson<ApiChapterDetailResponse>(
    `/api/v1/chapter/${cleanId}`,
  );
  const data = json.data;
  if (!data || typeof data.id !== 'number') {
    throw new Error('チャプター画像を読み込めませんでした');
  }

  const storageUrl = typeof data.storageUrl === 'string' ? data.storageUrl.trim() : '';
  const blocks = Array.isArray(data.content) ? data.content : [];
  const pageUrls = resolveChapterPageUrls(blocks, storageUrl);

  const initialImages = await fetchImagesAsBase64Batch(
    pageUrls.slice(0, 10),
    MANGARAW_SITE_REFERER,
    8,
  );

  const mangaTitle = data.manga?.title?.trim() || '';
  const chapterTitle = data.title?.trim() || `Chapter ${data.id}`;
  const fullTitle = mangaTitle ? `${mangaTitle} — ${chapterTitle}` : chapterTitle;

  return {
    title: fullTitle,
    url: `https://mangaraw.co.uk/chapter/${data.id}`,
    artist: mangaTitle || undefined,
    tags: [],
    pageUrls,
    initialImages,
    referer: MANGARAW_SITE_REFERER,
  };
}
