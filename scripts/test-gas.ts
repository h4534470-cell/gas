import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GasSimulatorEnvironment,
  type MockUpstreamRequest,
  type MockUpstreamResponse,
} from '../gas-sim/runtime.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Tiny valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

// Disguised PNG header + 3 consecutive MPEG-TS packets (188 * 3 = 564 bytes + 8 byte PNG = 572 bytes >= 400 bytes)
const tsPacket = () => {
  const p = Buffer.alloc(188, 0xaa);
  p[0] = 0x47;
  p[1] = 0x40;
  p[2] = 0x11;
  p[3] = 0x10;
  return p;
};
const DISGUISED_PNG_TS = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  tsPacket(),
  tsPacket(),
  tsPacket(),
]);

function makeTestPasswordHash(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, 10000, 32, 'sha256');
  return `pbkdf2$10000$${salt.toString('hex')}$${derived.toString('hex')}`;
}

interface TestCase {
  name: string;
  run: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(name: string, run: () => void | Promise<void>) {
  tests.push({ name, run });
}

interface ApiResult {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  json: Record<string, any>;
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function loginInSim(sim: GasSimulatorEnvironment, password: string): string {
  const res = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'POST',
    path: '/api/auth/login',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
    ip: '198.51.100.1',
  });
  assert.equal(res.status, 200, `Login failed: ${res.bodyText}`);
  assert.equal(res.json.ok, true);
  assert.ok(typeof res.json.token === 'string' && res.json.token.includes('.'));
  return res.json.token;
}

// Track dynamic counts/behaviors per URL in test suite
function createComprehensiveMockUpstream(state: {
  njavCalls: number;
  hkenSolved: boolean;
  cfSolved: boolean;
  failNukibooks: boolean;
  pashalismEmpty: boolean;
  bigListCount: number;
}) {
  return (req: MockUpstreamRequest): MockUpstreamResponse => {
    const u = new URL(req.url);
    const host = u.hostname.toLowerCase();

    // 0. HLS Playlists & Disguised PNG/TS segments (must precede generic .jpeg/.png check)
    if (host.includes('surrit.com') || host.includes('cdn.123av.com')) {
      if (u.pathname.endsWith('/playlist.m3u8')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          body: [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
            '720p/video.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
            '360p/video.m3u8',
          ].join('\n'),
        };
      }
      if (u.pathname.endsWith('/video.m3u8')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          body: [
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:6',
            '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
            '#EXTINF:6.0,',
            'seg0.jpeg',
            '#EXT-X-ENDLIST',
          ].join('\n'),
        };
      }
      if (u.pathname.endsWith('/seg0.jpeg')) {
        return {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
          body: DISGUISED_PNG_TS,
        };
      }
    }

    // 1. Images everywhere
    if (
      /\.(png|jpg|jpeg|webp|gif)(\?|$)/i.test(u.pathname) ||
      host.includes('thumb.') ||
      host.includes('cdn-img.')
    ) {
      return {
        status: 200,
        headers: { 'content-type': 'image/png' },
        body: TINY_PNG,
      };
    }

    // 1b. Binary image served as application/octet-stream -> magic-byte MIME sniff
    if (host.includes('octet-img.example')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
      };
    }

    // 1c. Range-capable MP4 media test endpoint
    if (host.includes('mp4-range.example')) {
      const fullPayload = Buffer.from('0123456789ABCDEF');
      const rangeHeader = req.headers.Range || req.headers.range || '';
      const m = rangeHeader.match(/bytes=(\d+)-(\d+)/i);
      if (m) {
        const start = Number.parseInt(m[1], 10);
        const end = Math.min(fullPayload.length - 1, Number.parseInt(m[2], 10));
        return {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': `bytes ${start}-${end}/${fullPayload.length}`,
            'accept-ranges': 'bytes',
          },
          body: fullPayload.subarray(start, end + 1),
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' },
        body: fullPayload,
      };
    }

    // 2. Test FlareSolverr mock (public-looking non-.local domain for SSRF test compatibility)
    if (host === 'solver.example.test' && u.pathname === '/v1') {
      const ct = req.headers['Content-Type'] || req.headers['content-type'] || '';
      assert.ok(ct.includes('application/json'), `Expected application/json contentType on POST, got "${ct}"`);
      const parsed = JSON.parse(String(req.payload || '{}')) as { url?: string };
      const requestedUrl = parsed.url || 'https://twrank.net/';
      state.cfSolved = true;

      if (requestedUrl.includes('njavtv.com')) {
        state.njavCalls++;
        const count = state.bigListCount > 0 ? state.bigListCount : 2;
        const pad = 'X'.repeat(state.bigListCount > 0 ? 450 : 12);
        const cards: string[] = [];
        for (let i = 1; i <= count; i++) {
          const slug = `vr-test-${String(i).padStart(3, '0')}`;
          cards.push(`
            <div class="thumbnail group">
              <a href="/ja/${slug}">
                <img data-src="https://cdn-img.njavtv.com/t${i}.png" alt="Video ${i}" />
              </a>
              <a class="text-secondary" href="/ja/${slug}">TEST-${i} ${pad}</a>
              <span class="absolute bottom-1 right-1">12:34</span>
            </div>
          `);
        }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            status: 'ok',
            solution: {
              url: requestedUrl,
              status: 200,
              userAgent: 'Mozilla/5.0 SolvedUA',
              cookies: [{ name: 'cf_clearance', value: 'mock-njav-token' }],
              response: `<html><body>${cards.join('')}</body></html>`,
            },
          }),
        };
      }

      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          status: 'ok',
          solution: {
            url: requestedUrl,
            status: 200,
            userAgent: 'Mozilla/5.0 SolvedUA',
            cookies: [{ name: 'cf_clearance', value: 'mock-cf-token-xyz' }],
            response: `
              <html><body>
                <a href="/videos/190001">
                  <img src="https://cdn-img.twrank.net/tw1.png" />
                  <span>Solved Twrank Video Title</span>
                </a>
              </body></html>
            `,
          },
        }),
      };
    }

    // 3. njavtv
    if (host.includes('njavtv.com')) {
      state.njavCalls++;
      if (u.pathname.includes('/genres')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: `
            <html><body>
              <a href="/ja/genres/vr">VR作品 <span class="text-nord10">123</span></a>
              <a href="/ja/genres/hd">高画質</a>
            </body></html>
          `,
        };
      }
      if (u.pathname.includes('/vr-test-001')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: `
            <html>
              <head>
                <meta property="og:title" content="NJAV-001 テスト動画タイトル" />
                <meta property="og:image" content="https://cdn-img.njavtv.com/p1.png" />
              </head>
              <body>
                <script>
                  const src = "https://surrit.com/abc-123/playlist.m3u8";
                </script>
              </body>
            </html>
          `,
        };
      }
      const count = state.bigListCount > 0 ? state.bigListCount : 2;
      const cards: string[] = [];
      const pad = 'X'.repeat(state.bigListCount > 0 ? 450 : 12);
      for (let i = 1; i <= count; i++) {
        const slug = `vr-test-${String(i).padStart(3, '0')}`;
        cards.push(`
          <div class="thumbnail group">
            <a href="/ja/${slug}">
              <img data-src="https://cdn-img.njavtv.com/t${i}.png" alt="Video ${i}" />
            </a>
            <a class="text-secondary" href="/ja/${slug}">TEST-${i} ${pad}</a>
            <span class="absolute bottom-1 right-1">12:34</span>
          </div>
        `);
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: `<html><body>${cards.join('')}</body></html>`,
      };
    }

    // 4. Recombee (MissAV fallback)
    if (host.includes('recombee.com')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          recomms: [
            {
              id: 'ssis-001-ja',
              values: {
                title_ja: 'SSIS-001 MissAV Recombeeテスト',
                dvd_id: 'SSIS-001',
                duration: 3600,
                genres: ['ハイビジョン'],
              },
            },
          ],
        }),
      };
    }

    // 5. 123av / javgg / f4jav fallback (MissAV + XSZ-AV + Video extraction)
    if (host.includes('f4jav.xyz')) {
      if (u.pathname.includes('/api/play/')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            src: 'https://surrit.com/ssis-001/playlist.m3u8',
            type: 'hls',
          }),
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html><body><div id="player" data-api="/api/play/ssis001"></div></body></html>',
      };
    }

    if (host.includes('123av.com') || host.includes('javgg.net')) {
      if (host.includes('javgg.net') && u.pathname.includes('/jav/')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: `
            <html>
              <head><meta property="og:title" content="SSIS-001 テスト" /></head>
              <body>
                <h1>SSIS-001 テスト</h1>
                <iframe src="https://f4jav.xyz/e/ssis001"></iframe>
              </body>
            </html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: `
          <html><body>
            <div class="box-item">
              <a class="thumb" href="/ja/v/ssis-001">
                <img src="https://cdn-img.123av.com/s1.png" />
                <div class="duration">60:00</div>
              </a>
              <div class="detail"><a href="/ja/v/ssis-001">SSIS-001 テスト</a></div>
            </div>
            <script>const m = "https://cdn.123av.com/hls/ssis001/master.m3u8";</script>
          </body></html>
        `,
      };
    }

    // 6. XVideos
    if (host.includes('xvideos.com')) {
      if (u.pathname.includes('/video.')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: `
            <html><body>
              <script>
                html5player.setVideoTitle('XV Test Video Title');
                html5player.setThumbUrl('https://cdn-img.xvideos.com/th1.png');
                html5player.setVideoHLS('https://hls-cdn.xvideos.com/v1/hls.m3u8');
              </script>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: `
          <html><body>
            <div id="video_9911" data-id="9911" class="thumb-block">
              <div class="thumb"><a href="/video.abcd9911/xv_test"><img data-src="https://cdn-img.xvideos.com/xv1.png" /></a></div>
              <p class="title"><a href="/video.abcd9911/xv_test" title="XV Video Title">XV Video Title</a><span class="duration">10 min</span></p>
            </div>
          </body></html>
        `,
      };
    }

    // 7. Jable.tv (RSS + detail)
    if (host.includes('jable.tv')) {
      if (u.pathname.includes('/rss')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/xml' },
          body: `
            <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
              <channel>
                <item>
                  <title>JABLE-001 Jableテスト動画</title>
                  <link>https://jable.tv/videos/jable-001/</link>
                  <media:thumbnail url="https://cdn-img.jable.tv/j1.png" />
                </item>
              </channel>
            </rss>
          `,
        };
      }
      if (u.pathname.includes('/videos/')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><head><meta property="og:title" content="JABLE-001 Detail" /></head>
            <body><script>var hlsUrl = 'https://cdn.jable.tv/jable001/playlist.m3u8';</script></body></html>
          `,
        };
      }
      // Main page returns 403 so RSS fallback is exercised automatically!
      return {
        status: 403,
        headers: { 'content-type': 'text/html' },
        body: 'Just a moment...',
      };
    }

    // 8. XSZ-AV
    if (host.includes('xsz-av.com')) {
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <article class="loop-video">
              <a href="https://jp.xsz-av.com/videos/xsz-99/" title="XSZ Video 99">
                <img src="https://cdn-img.xsz-av.com/x99.png" />
              </a>
              <span class="duration">15:20</span>
            </article>
          </body></html>
        `,
      };
    }

    // 9. Twrank (challenges with CF 403 until solved!)
    if (host.includes('twrank.net')) {
      const cookieHeader = req.headers.Cookie || req.headers.cookie || '';
      if (!state.cfSolved && !cookieHeader.includes('mock-cf-token-xyz')) {
        return {
          status: 403,
          headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
          body: '<html><title>Just a moment...</title></html>',
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <a href="/videos/190001">
              <img src="https://cdn-img.twrank.net/tw1.png" />
              <span>Twrank Video After CF</span>
            </a>
          </body></html>
        `,
      };
    }

    // 10. Pornhub JP
    if (host.includes('pornhub.com')) {
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <li class="pcVideoListItem" data-video-vkey="ph12345">
              <a href="/view_video.php?viewkey=ph12345" title="PHテスト動画">
                <img data-src="https://cdn-img.pornhub.com/ph1.png" />
              </a>
              <var class="duration">08:12</var>
              <span class="title"><a href="/view_video.php?viewkey=ph12345">PHテスト動画</a></span>
            </li>
          </body></html>
        `,
      };
    }

    // 11. momon-ga
    if (host.includes('momon-ga.com')) {
      if (u.pathname.includes('/fanzine/9001')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1>モモンガテスト同人</h1>
              <div id="post-hentai">
                <img src="https://cdn-img.momon-ga.com/galleries/p1.png" />
                <img src="https://cdn-img.momon-ga.com/galleries/p2.png" />
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <div class="post-list">
              <a href="https://momon-ga.com/fanzine/9001/">
                <img src="https://cdn-img.momon-ga.com/cov.png" />
                <span>モモンガテスト同人</span>
              </a>
            </div>
          </body></html>
        `,
      };
    }

    // 12. Hitomi.la / gold-usergeneratedcontent.net (binary .nozomi + gg.js + galleryinfo.js!)
    if (host.includes('gold-usergeneratedcontent.net') || host.includes('hitomi.la')) {
      if (u.pathname.endsWith('.nozomi')) {
        // Two gallery IDs: 200001 and 200002 in big-endian uint32
        const buf = Buffer.alloc(8);
        buf.writeUInt32BE(200001, 0);
        buf.writeUInt32BE(200002, 4);
        return {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
          body: buf,
        };
      }
      if (u.pathname.endsWith('/gg.js')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/javascript' },
          body: `
            gg = {};
            gg.b = '1700000000/';
            gg.m = function(g) { return 0; };
            gg.s = function(h) {
              var m = /(..)(.)$/.exec(h);
              return parseInt(m[2] + m[1], 16).toString(10);
            };
          `,
        };
      }
      if (u.pathname.includes('/galleries/')) {
        const gid = u.pathname.match(/(\d+)\.js/)?.[1] || '200001';
        const jsonObj = {
          id: gid,
          title: `Hitomi Gallery ${gid}`,
          language: 'japanese',
          type: 'doujinshi',
          tags: [{ tag: 'original' }],
          files: [
            {
              name: '01.png',
              hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
              hasavif: 0,
              haswebp: 1,
              width: 800,
              height: 1200,
            },
          ],
        };
        return {
          status: 200,
          headers: { 'content-type': 'application/javascript' },
          body: `var galleryinfo = ${JSON.stringify(jsonObj)};`,
        };
      }
    }

    // 13. NukiBooks
    if (host.includes('nukibooks.com')) {
      if (state.failNukibooks) {
        return { status: 500, headers: {}, body: 'Upstream 500 error' };
      }
      if (u.pathname.includes('/articles/5001')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1 class="detail-ttl">ヌキブックス作品5001</h1>
              <div class="article-page-list">
                <img src="https://cdn-img.nukibooks.com/pg1.png" />
                <img src="https://cdn-img.nukibooks.com/pg2.png" />
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <a class="gallery-item" href="https://nukibooks.com/articles/5001/">
              <div class="gallery-item-figure"><img src="https://cdn-img.nukibooks.com/b1.png" /></div>
              <div class="gallery-item-ttl">ヌキブックス作品5001</div>
            </a>
          </body></html>
        `,
      };
    }

    // 14. MangaRaw API (api.mangarw.com/api/v1)
    if (host.includes('mangarw.com') || host.includes('mangaraw.co.uk')) {
      if (u.pathname.startsWith('/api/v1/genres')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: [{ id: 1, name: 'ファンタジー', mangaCount: 12 }],
          }),
        };
      }
      if (u.pathname === '/api/v1/manga/777') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: {
              id: 777,
              title: 'テスト漫画RAW作品',
              image: 'https://cdn-img.mangarw.com/c777.png',
              description: 'あらすじテスト',
              status: 'ongoing',
              genres: [{ id: 1, name: 'ファンタジー' }],
              chapterCount: 1,
            },
          }),
        };
      }
      if (u.pathname === '/api/v1/manga/777/chapters') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: [{ id: 77701, title: '第1話', index: 1, createdAt: '2026-01-01T00:00:00Z' }],
          }),
        };
      }
      if (u.pathname === '/api/v1/chapter/77701') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: {
              id: 77701,
              title: '第1話',
              mangaId: 777,
              manga: { id: 777, title: 'テスト漫画RAW作品' },
              storageUrl: '',
              content: [
                {
                  type: 'hotlink',
                  data: [
                    'https://cdn-img.mangarw.com/p1.png',
                    'https://cdn-img.mangarw.com/p2.png',
                  ],
                },
              ],
            },
          }),
        };
      }
      if (u.pathname.startsWith('/api/v1/browse') || u.pathname.startsWith('/api/v1/search')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: [
              {
                id: 777,
                title: 'テスト漫画RAW作品',
                image: 'https://cdn-img.mangarw.com/c777.png',
                latestChapter: { id: 77701, title: '第1話' },
                updatedAt: '2026-01-01T00:00:00Z',
              },
            ],
            pagination: { page: 1, hasMore: true },
          }),
        };
      }
    }

    // 15. Pashalism
    if (host.includes('pashalism.com')) {
      if (state.pashalismEmpty) {
        return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body></body></html>' };
      }
      if (u.pathname.includes('/archives/101')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1 class="entry-title">ぱしゃりずむ記事101</h1>
              <div class="entry-content">
                <a href="https://cdn-img.pashalism.com/full1.png"><img src="https://cdn-img.pashalism.com/th1.png" /></a>
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <article class="post">
              <img src="https://cdn-img.pashalism.com/th1.png" />
              <h2 class="post-title"><a href="https://pashalism.com/archives/101">ぱしゃりずむ記事101</a></h2>
            </article>
          </body></html>
        `,
      };
    }

    // 16. Eropuru
    if (host.includes('eropuru.com')) {
      if (u.pathname.includes('/package/202')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1 class="dmm-box__title">エロプル記事202</h1>
              <ul class="photo-grid">
                <li><img class="photo-grid__img" src="https://www.eropuru.com/img/e1.png" /></li>
              </ul>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <article class="dmm-box">
              <button data-dmm-link="202">詳細</button>
              <div class="dmm-box__title">エロプル記事202</div>
              <ul class="photo-grid">
                <li><img class="photo-grid__img" src="https://cdn-img.eropuru.com/ec1.png" /></li>
              </ul>
            </article>
          </body></html>
        `,
      };
    }

    // 17. Nijigazo
    if (host.includes('niji-gazo.com')) {
      if (u.pathname.includes('/archives/303')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1 class="entry-title">虹画像記事303</h1>
              <div class="entry-content">
                <video src="https://cdn-img.niji-gazo.com/v303.mp4" poster="https://cdn-img.niji-gazo.com/p303.png"></video>
                <img src="https://cdn-img.niji-gazo.com/img303.png" />
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <article>
              <img src="https://cdn-img.niji-gazo.com/cov303.png" />
              <h2><a href="https://niji-gazo.com/archives/303">虹画像記事303</a></h2>
            </article>
          </body></html>
        `,
      };
    }

    // 18. h-ken
    if (host.includes('h-ken.net')) {
      if (u.pathname.includes('/txt/contents/88')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1 class="contentsTitle">エチケン小説タイトル</h1>
              <div class="sentenceBox">
                <p>第一段落のテスト本文です。</p>
                <p>第二段落のテスト本文です。</p>
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <ul>
              <li class="searchRow">
                <a href="https://www.h-ken.net/txt/contents/88/">エチケン小説タイトル</a>
                <a href="https://www.h-ken.net/txt/user/1/">著者A</a>
              </li>
            </ul>
          </body></html>
        `,
      };
    }

    // 19. min-h
    if (host.includes('min-h.com')) {
      if (u.pathname.includes('/story/44')) {
        return {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: `
            <html><body>
              <h1>min-h 小説44</h1>
              <div class="post_content">
                <p>みんエチテスト本文1。</p>
                <p>みんエチテスト本文2。</p>
              </div>
            </body></html>
          `,
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: `
          <html><body>
            <article>
              <h2><a href="https://min-h.com/story/44/">min-h 小説44</a></h2>
            </article>
          </body></html>
        `,
      };
    }

    return {
      status: 404,
      headers: { 'content-type': 'text/plain' },
      body: `Unmocked URL: ${req.url}`,
    };
  };
}

// =========================================================================
// Test Definitions
// =========================================================================

test('1. Build artifacts integrity & exact UI/copy preservation', () => {
  const manifestPath = path.join(ROOT_DIR, 'gas/appsscript.json');
  const codeGsPath = path.join(ROOT_DIR, 'gas/Code.gs');
  const indexHtmlPath = path.join(ROOT_DIR, 'gas/Index.html');

  assert.ok(fs.existsSync(manifestPath), 'gas/appsscript.json missing');
  assert.ok(fs.existsSync(codeGsPath), 'gas/Code.gs missing');
  assert.ok(fs.existsSync(indexHtmlPath), 'gas/Index.html missing');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.equal(manifest.webapp.access, 'ANYONE_ANONYMOUS');

  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  assert.ok(!/src=["']\/?assets\//i.test(html), 'Found uninlined /assets/ script in Index.html');
  assert.ok(!/href=["']\/?assets\//i.test(html), 'Found uninlined /assets/ link in Index.html');
  assert.ok(html.includes('<title>中学・学習サイト — 5教科 要点まとめ・一問一答・確認テスト</title>'));

  // Ensure all 16 site names and exact UI labels survived untouched
  for (const label of [
    '中学・学習サイト',
    'MissAV',
    'XVideos',
    'Jable.tv',
    'XSZ-AV',
    'Twrank',
    'Pornhub',
    'njavtv',
    'momon-ga',
    'Hitomi.la',
    'NukiBooks',
    'MangaRaw',
    'ぱしゃりずむ',
    'エロプル',
    '虹画像',
    'エチケン',
    'min-h',
  ]) {
    assert.ok(html.includes(label), `Missing exact UI label "${label}" in gas/Index.html`);
  }

  const codeGs = fs.readFileSync(codeGsPath, 'utf8');
  for (const fn of [
    'function doGet(',
    'function doPost(',
    'function gasApiDispatch(',
    'function gasProxyImageBase64(',
    'function gasProxyImagesBatch(',
    'function gasHlsProxy(',
    'function gasFetchBinaryBase64(',
  ]) {
    assert.ok(codeGs.includes(fn), `Missing top-level Apps Script entrypoint: ${fn}`);
  }

  const hiddenOrControlRe =
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u0600-\u0605\u061C\u115F\u1160\u17B4\u17B5\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFF\u{E0000}-\u{E007F}\p{Cf}]/u;
  assert.ok(!hiddenOrControlRe.test(codeGs), 'gas/Code.gs contains hidden/bidi/control Unicode');
  assert.ok(!hiddenOrControlRe.test(html), 'gas/Index.html contains hidden/bidi/control Unicode');
});

test('2. doGet HTML output, doGet JSON API mode, and doPost JSON dispatch', () => {
  const sim = new GasSimulatorEnvironment();

  const htmlOut = sim.invoke<{
    getTitle(): string;
    getXFrameOptionsMode(): string;
    getContent(): string;
  }>('doGet', { parameter: {} });

  assert.equal(
    htmlOut.getTitle(),
    '中学・学習サイト — 5教科 要点まとめ・一問一答・確認テスト',
  );
  assert.equal(htmlOut.getXFrameOptionsMode(), 'ALLOWALL');
  assert.ok(htmlOut.getContent().includes('<!doctype html>'));

  const apiGetOut = sim.invoke<{ getContent(): string }>('doGet', {
    parameter: { api: '1', path: '/api/health' },
  });
  assert.equal(JSON.parse(apiGetOut.getContent()).ok, true);

  const postOut = sim.invoke<{ getContent(): string }>('doPost', {
    postData: { contents: JSON.stringify({ method: 'GET', path: '/api/health' }) },
  });
  assert.equal(JSON.parse(postOut.getContent()).ok, true);
});

test('3. Auth PBKDF2 login, stateless cross-VM token verification, 401 & 429 rate-limit', () => {
  const pw = 'streamlens-sim-pass-2026';
  const sim = new GasSimulatorEnvironment({
    initialScriptProperties: {
      APP_PASSWORD_HASH: makeTestPasswordHash(pw),
    },
  });

  // Unauthenticated access -> 401
  const unauth = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/genres?site=njavtv',
  });
  assert.equal(unauth.status, 401);

  // Wrong password -> 401
  const bad = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'POST',
    path: '/api/auth/login',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
    ip: '203.0.113.9',
  });
  assert.equal(bad.status, 401);

  // Valid login -> token, then verify in brand new VM context via PropertiesService SESSION_SECRET
  const token = loginInSim(sim, pw);
  const verified = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/auth/verify',
    headers: authHeader(token),
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.ok, true);

  // Rate-limit -> 12th attempt triggers 429
  for (let i = 0; i < 12; i++) {
    sim.invokeRpc<ApiResult>('gasApiDispatch', {
      method: 'POST',
      path: '/api/auth/login',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
      ip: '203.0.113.55',
    });
  }
  const throttled = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'POST',
    path: '/api/auth/login',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pw }),
    ip: '203.0.113.55',
  });
  assert.equal(throttled.status, 429);
});

test('4. CacheService >100KB chunking, >250 char key hashing, ?refresh=1, and skipCache on empty', () => {
  const state = {
    njavCalls: 0,
    hkenSolved: false,
    cfSolved: false,
    failNukibooks: false,
    pashalismEmpty: true,
    bigListCount: 240,
  };
  const pw = 'cache-test-pw';
  const sim = new GasSimulatorEnvironment({
    initialScriptProperties: {
      APP_PASSWORD_HASH: makeTestPasswordHash(pw),
      FLARESOLVERR_URL: 'https://solver.example.test/v1',
    },
    upstreamHandler: createComprehensiveMockUpstream(state),
  });
  const token = loginInSim(sim, pw);

  // 4a. Long search query (>250 chars) + large payload (>100KB) chunks across CacheService
  const longQuery = 'longquery_'.repeat(30);
  const r1 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: `/api/search?q=${encodeURIComponent(longQuery)}`,
    headers: authHeader(token),
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);
  assert.equal(r1.json.cached, false);
  assert.ok(r1.bodyText.length > 105 * 1024, `Expected >105KB payload, got ${r1.bodyText.length}`);

  const cacheSnapshot = sim.getCacheSnapshot();
  assert.ok(
    Array.from(cacheSnapshot.keys()).some((k) => k.includes('__chunk_meta')),
    'Expected >100KB CacheService entry to be chunked',
  );

  // Second invocation hits chunked CacheService in a fresh VM without touching upstream!
  const prevCalls = state.njavCalls;
  const r2 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: `/api/search?q=${encodeURIComponent(longQuery)}`,
    headers: authHeader(token),
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.cached, true);
  assert.equal(r2.json.videos.length, r1.json.videos.length);
  assert.equal(r2.json.videos[0]?.code, r1.json.videos[0]?.code);
  assert.equal(state.njavCalls, prevCalls, 'Cache hit should not call upstream');

  // ?refresh=1 bypasses cache
  const r3 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: `/api/search?q=${encodeURIComponent(longQuery)}&refresh=1`,
    headers: authHeader(token),
  });
  assert.equal(r3.status, 200);
  assert.equal(r3.json.cached, false);
  assert.equal(state.njavCalls, prevCalls + 1);

  // 4b. Empty list result must skipCache
  const p1 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/pashalism/list?page=1',
    headers: authHeader(token),
  });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 0);

  state.pashalismEmpty = false;
  const p2 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/pashalism/list?page=1',
    headers: authHeader(token),
  });
  assert.equal(p2.status, 200);
  assert.equal(p2.json.cached, false);
  assert.equal(p2.json.items.length, 1, 'Empty result should not have been cached');
});

test('5. All 16 sites, details, fallbacks, Base64 thumbnails, and forbidden header check', () => {
  const state = {
    njavCalls: 0,
    hkenSolved: false,
    cfSolved: false,
    failNukibooks: false,
    pashalismEmpty: false,
    bigListCount: 0,
  };
  const pw = 'all-sites-pw';
  const sim = new GasSimulatorEnvironment({
    initialScriptProperties: {
      APP_PASSWORD_HASH: makeTestPasswordHash(pw),
    },
    upstreamHandler: createComprehensiveMockUpstream(state),
  });
  const token = loginInSim(sim, pw);
  const hdrs = authHeader(token);

  // 1. njavtv
  const njavGenres = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/genres?site=njavtv',
    headers: hdrs,
  });
  assert.equal(njavGenres.json.ok, true);
  assert.ok(njavGenres.json.genres.length > 0);

  // 2. MissAV (Recombee + curated genres + Base64 thumbnails)
  const missav = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/missav/browse?mode=genres&page=1',
    headers: hdrs,
  });
  assert.equal(missav.json.ok, true);
  assert.ok(missav.json.videos.length > 0);
  assert.ok(String(missav.json.videos[0].thumbnail).startsWith('data:image/png;base64,'));

  // 3. XVideos
  const xv = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/xvideos/list?page=1',
    headers: hdrs,
  });
  assert.equal(xv.json.ok, true);
  assert.equal(xv.json.videos.length, 1);

  // 4. Jable (RSS fallback when HTML is 403)
  const jable = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/jable/list?page=1',
    headers: hdrs,
  });
  assert.equal(jable.json.ok, true);
  assert.equal(jable.json.videos.length, 1);

  // 5. XSZ-AV
  const xszav = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/xszav/list?page=1',
    headers: hdrs,
  });
  assert.equal(xszav.json.ok, true);
  assert.equal(xszav.json.videos.length, 1);

  // 6. Pornhub
  const ph = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/pornhub/list?page=1',
    headers: hdrs,
  });
  assert.equal(ph.json.ok, true);
  assert.equal(ph.json.videos.length, 1);

  // 7. momon-ga list + detail
  const momo = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/momon-ga/list?category=chin&page=1',
    headers: hdrs,
  });
  assert.equal(momo.json.ok, true);
  assert.equal(momo.json.items.length, 1);

  const momoDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/momon-ga/detail?url=https://momon-ga.com/fanzine/9001/',
    headers: hdrs,
  });
  assert.equal(momoDetail.json.ok, true);
  assert.equal(momoDetail.json.manga.pageUrls.length, 2);

  // 8. Hitomi.la (.nozomi binary big-endian + galleries/*.js + gg.js)
  const hitomi = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/hitomi/list?language=japanese&page=1',
    headers: hdrs,
  });
  assert.equal(hitomi.json.ok, true);
  assert.equal(hitomi.json.items.length, 2);

  const hitomiDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/hitomi/detail?id=200001',
    headers: hdrs,
  });
  assert.equal(hitomiDetail.json.ok, true);
  assert.equal(hitomiDetail.json.manga.pageUrls.length, 1);

  // 9. NukiBooks list + detail
  const nuki = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/nukibooks/list?page=1',
    headers: hdrs,
  });
  assert.equal(nuki.json.ok, true);
  assert.equal(nuki.json.items.length, 1);

  const nukiDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/nukibooks/detail?url=https://nukibooks.com/articles/5001/',
    headers: hdrs,
  });
  assert.equal(nukiDetail.json.ok, true);
  assert.equal(nukiDetail.json.manga.pageUrls.length, 2);

  // 10. MangaRaw list + manga + detail
  const mrawList = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/mangaraw/list?page=1&includeGenres=1',
    headers: hdrs,
  });
  assert.equal(mrawList.json.ok, true);
  assert.equal(mrawList.json.items.length, 1);
  assert.equal(mrawList.json.genres.length, 1);

  const mrawManga = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/mangaraw/manga?id=777',
    headers: hdrs,
  });
  assert.equal(mrawManga.json.ok, true);
  assert.equal(mrawManga.json.manga.chapters.length, 1);

  const mrawDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/mangaraw/detail?chapterId=77701',
    headers: hdrs,
  });
  assert.equal(mrawDetail.json.ok, true);
  assert.equal(mrawDetail.json.manga.initialImages.length, 2);

  // 11. Pashalism
  const pasha = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/pashalism/list?page=1',
    headers: hdrs,
  });
  assert.equal(pasha.json.ok, true);
  assert.equal(pasha.json.items.length, 1);

  // 12. Eropuru
  const eropuru = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/eropuru/list?page=1',
    headers: hdrs,
  });
  assert.equal(eropuru.json.ok, true);
  assert.equal(eropuru.json.items.length, 1);

  // 13. Nijigazo list + detail (video + images)
  const niji = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/nijigazo/list?page=1',
    headers: hdrs,
  });
  assert.equal(niji.json.ok, true);
  assert.equal(niji.json.items.length, 1);

  const nijiDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/nijigazo/detail?url=https://niji-gazo.com/archives/303',
    headers: hdrs,
  });
  assert.equal(nijiDetail.json.ok, true);
  assert.equal(nijiDetail.json.video.streams.length, 1);
  assert.equal(nijiDetail.json.manga.pageUrls.length, 1);

  // 14. h-ken
  const hken = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/hken/list?page=1',
    headers: hdrs,
  });
  assert.equal(hken.json.ok, true);
  assert.equal(hken.json.items.length, 1);

  const hkenDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/hken/detail?url=https://www.h-ken.net/txt/contents/88/',
    headers: hdrs,
  });
  assert.equal(hkenDetail.json.ok, true);
  assert.ok(hkenDetail.json.novel.blocks.length >= 2);

  // 15. min-h
  const minh = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/minh/list?page=1',
    headers: hdrs,
  });
  assert.equal(minh.json.ok, true);
  assert.equal(minh.json.items.length, 1);

  const minhDetail = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/minh/detail?url=https://min-h.com/story/44/',
    headers: hdrs,
  });
  assert.equal(minhDetail.json.ok, true);
  assert.equal(minhDetail.json.novel.blocks.length, 2);

  // 16. Video extraction + batch manga pages + HLS variants
  const videoRes = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/video?site=missav&slug=ssis-001',
    headers: hdrs,
  });
  assert.equal(videoRes.json.ok, true);
  assert.ok(videoRes.json.video.streams.length > 0);

  const batchPages = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'POST',
    path: '/api/manga/pages',
    headers: { 'Content-Type': 'application/json', ...hdrs },
    body: JSON.stringify({
      urls: ['https://cdn-img.momon-ga.com/p1.png'],
      referer: 'https://momon-ga.com/',
    }),
  });
  assert.equal(batchPages.json.ok, true);
  assert.ok(batchPages.json.images[0].base64.startsWith('data:image/png;base64,'));

  const variantsRes = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: `/api/hls-variants?url=${encodeURIComponent('https://surrit.com/abc-123/playlist.m3u8')}`,
    headers: hdrs,
  });
  assert.equal(variantsRes.json.ok, true);
  assert.equal(variantsRes.json.variants.length, 2);
});

test('6. gasProxyImageBase64 & gasHlsProxy manifest rewrite + disguised PNG TS strip', () => {
  const state = {
    njavCalls: 0,
    hkenSolved: false,
    cfSolved: false,
    failNukibooks: false,
    pashalismEmpty: false,
    bigListCount: 0,
  };
  const sim = new GasSimulatorEnvironment({
    upstreamHandler: createComprehensiveMockUpstream(state),
  });

  const imgDto = sim.invokeRpc<{ ok: boolean; dataUrl: string }>(
    'gasProxyImageBase64',
    'https://cdn-img.hitomi.la/1.png',
  );
  assert.equal(imgDto.ok, true);
  assert.ok(imgDto.dataUrl.startsWith('data:image/png;base64,'));

  // Verify Referer header mapping for Hitomi
  const imgCall = sim.upstreamCallLog.find((c) => c.url.includes('cdn-img.hitomi.la'));
  assert.equal(imgCall?.headers.Referer, 'https://hitomi.la/');

  // Master playlist rewrite
  const m3u8Master = sim.invokeRpc<{ ok: boolean; isM3u8: boolean; bodyText: string }>(
    'gasHlsProxy',
    { url: 'https://surrit.com/abc-123/playlist.m3u8' },
  );
  assert.equal(m3u8Master.ok, true);
  assert.equal(m3u8Master.isM3u8, true);
  assert.ok(m3u8Master.bodyText.includes('/api/hls-proxy?url=https%3A%2F%2Fsurrit.com%2Fabc-123%2F720p%2Fvideo.m3u8'));

  // Media playlist rewrite (AES key URI & segment URI)
  const m3u8Media = sim.invokeRpc<{ ok: boolean; isM3u8: boolean; bodyText: string }>(
    'gasHlsProxy',
    { url: 'https://surrit.com/abc-123/720p/video.m3u8' },
  );
  assert.equal(m3u8Media.ok, true);
  assert.ok(
    m3u8Media.bodyText.includes('URI="/api/hls-proxy?url=https%3A%2F%2Fsurrit.com%2Fabc-123%2F720p%2Fenc.key'),
  );
  assert.ok(
    m3u8Media.bodyText.includes('/api/hls-proxy?url=https%3A%2F%2Fsurrit.com%2Fabc-123%2F720p%2Fseg0.jpeg'),
  );

  // Disguised PNG header before TS sync byte 0x47 -> stripped cleanly!
  const seg = sim.invokeRpc<{
    ok: boolean;
    contentType: string;
    bodyBase64: string;
  }>('gasHlsProxy', { url: 'https://surrit.com/abc-123/720p/seg0.jpeg' });
  assert.equal(seg.ok, true);
  assert.equal(seg.contentType, 'video/mp2t');
  const decoded = Buffer.from(seg.bodyBase64, 'base64');
  assert.equal(decoded[0], 0x47);
  assert.equal(decoded.length, 564);

  // Magic-byte sniffing when Content-Type is application/octet-stream
  const sniffedImg = sim.invokeRpc<{ ok: boolean; dataUrl: string }>(
    'gasProxyImageBase64',
    'https://octet-img.example/bin',
  );
  assert.equal(sniffedImg.ok, true);
  assert.ok(sniffedImg.dataUrl.startsWith('data:image/jpeg;base64,'));

  // /api/image-proxy JSON route in gasApiDispatch
  const apiImgProxy = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: `/api/image-proxy?url=${encodeURIComponent('https://octet-img.example/bin')}`,
  });
  assert.equal(apiImgProxy.status, 200);
  assert.ok(String(apiImgProxy.json.dataUrl).startsWith('data:image/jpeg;base64,'));

  // 206 Range forwarding in gasHlsProxy
  const rangeRes = sim.invokeRpc<{
    ok: boolean;
    status: number;
    contentRange?: string;
    bodyBase64?: string;
  }>('gasHlsProxy', {
    url: 'https://mp4-range.example/video.mp4',
    range: 'bytes=0-3',
  });
  assert.equal(rangeRes.ok, true);
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.contentRange, 'bytes 0-3/16');
  assert.equal(Buffer.from(rangeRes.bodyBase64 || '', 'base64').toString('utf8'), '0123');

  // Batched parallel image proxy RPC
  const batchImgs = sim.invokeRpc<{ ok: boolean; results: Record<string, string> }>(
    'gasProxyImagesBatch',
    ['https://cdn-img.hitomi.la/1.png', 'https://octet-img.example/bin'],
  );
  assert.equal(batchImgs.ok, true);
  assert.ok(batchImgs.results['https://cdn-img.hitomi.la/1.png']?.startsWith('data:image/png;base64,'));
  assert.ok(batchImgs.results['https://octet-img.example/bin']?.startsWith('data:image/jpeg;base64,'));
});

test('7. FlareSolverr 403 challenge solve & cf_v1 persistence across VM invocations', () => {
  const state = {
    njavCalls: 0,
    hkenSolved: false,
    cfSolved: false,
    failNukibooks: false,
    pashalismEmpty: false,
    bigListCount: 0,
  };
  const pw = 'cf-test-pw';
  const sim = new GasSimulatorEnvironment({
    initialScriptProperties: {
      APP_PASSWORD_HASH: makeTestPasswordHash(pw),
    },
    upstreamHandler: createComprehensiveMockUpstream(state),
  });
  const token = loginInSim(sim, pw);

  // Without FlareSolverr -> returns cloudflareBlocked: true
  const blocked = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/twrank/list?period=daily&page=1',
    headers: authHeader(token),
  });
  assert.equal(blocked.json.ok, false);
  assert.equal(blocked.json.cloudflareBlocked, true);

  // With FlareSolverr header -> solves & stores cf_clearance in GasScriptCache
  const solved = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/twrank/list?period=daily&page=1&refresh=1',
    headers: {
      ...authHeader(token),
      'x-flaresolverr-url': 'https://solver.example.test/v1',
    },
  });
  assert.equal(solved.json.ok, true, `Expected solver to succeed: ${solved.bodyText}`);
  assert.equal(solved.json.videos.length, 1);

  // Fresh page (page=2) WITHOUT solver header succeeds using persisted cf_clearance!
  const solverCallsBefore = sim.upstreamCallLog.filter((c) =>
    c.url.includes('solver.example.test'),
  ).length;
  const page2 = sim.invokeRpc<ApiResult>('gasApiDispatch', {
    method: 'GET',
    path: '/api/sites/twrank/list?period=daily&page=2',
    headers: authHeader(token),
  });
  assert.equal(page2.json.ok, true);
  assert.equal(page2.json.videos.length, 1);
  const solverCallsAfter = sim.upstreamCallLog.filter((c) =>
    c.url.includes('solver.example.test'),
  ).length;
  assert.equal(solverCallsAfter, solverCallsBefore);
});

test('8. SSRF protection blocks localhost, private IPs, metadata IPs, and non-HTTP schemes', () => {
  const dangerous = [
    'http://127.0.0.1/secret',
    'https://localhost/admin',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/internal',
    'https://[::1]/loopback',
    'ftp://example.com/file',
  ];
  const sim = new GasSimulatorEnvironment();

  for (const target of dangerous) {
    const imgRes = sim.invokeRpc<{ ok: boolean }>('gasProxyImageBase64', target);
    assert.equal(imgRes.ok, false, `Expected gasProxyImageBase64 to block ${target}`);

    const hlsRes = sim.invokeRpc<{ ok: boolean; status: number }>('gasHlsProxy', {
      url: target,
    });
    assert.equal(hlsRes.ok, false, `Expected gasHlsProxy to block ${target}`);
    assert.equal(hlsRes.status, 400);
  }
});

test('9. Polyfills: GasURL opaque data: URLs, dot-segment normalization, default ports & GasBuffer', async () => {
  const vm = await import('node:vm');
  const codeGs = fs.readFileSync(path.join(ROOT_DIR, 'gas/Code.gs'), 'utf8');
  const sandbox: Record<string, unknown> = {
    Logger: { log: () => {} },
    console: { log: () => {}, warn: () => {}, error: () => {} },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(codeGs, ctx, { filename: 'gas/Code.gs' });

  const UrlCtor = ctx.URL as new (input: string, base?: string) => {
    protocol: string;
    host: string;
    port: string;
    pathname: string;
    href: string;
    toString(): string;
  };
  const BufCtor = ctx.Buffer as {
    from(input: string | number[], enc?: string): Uint8Array & {
      toString(enc?: string): string;
      readUInt16BE(off?: number): number;
      writeUInt16BE(val: number, off?: number): number;
      includes(val: string | number): boolean;
    };
    alloc(len: number): Uint8Array & {
      writeUInt16BE(val: number, off?: number): number;
      readUInt16BE(off?: number): number;
    };
  };

  // Opaque data: URL resolved with base must preserve data: URI
  const dataUrl = new UrlCtor('data:image/png;base64,abc', 'https://example.com/a/b');
  assert.equal(dataUrl.protocol, 'data:');
  assert.equal(dataUrl.toString(), 'data:image/png;base64,abc');

  // Dot-segments + default port stripping
  const normUrl = new UrlCtor('../seg/0.ts', 'https://cdn.example.com:443/hls/720p/video.m3u8');
  assert.equal(normUrl.port, '');
  assert.equal(normUrl.host, 'cdn.example.com');
  assert.equal(normUrl.toString(), 'https://cdn.example.com/hls/seg/0.ts');

  const httpDefaultPort = new UrlCtor('http://example.org:80/foo/../bar');
  assert.equal(httpDefaultPort.port, '');
  assert.equal(httpDefaultPort.toString(), 'http://example.org/bar');

  // GasBuffer binary helpers
  const b = BufCtor.alloc(4);
  b.writeUInt16BE(0x1234, 0);
  assert.equal(b.readUInt16BE(0), 0x1234);
  assert.equal(BufCtor.from('hello world').includes('world'), true);
});

async function main() {
  let passed = 0;
  for (const t of tests) {
    try {
      await t.run();
      console.log(`PASS: ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${t.name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\n[test-gas] ${passed}/${tests.length} test suites passed`);
  if (passed !== tests.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
