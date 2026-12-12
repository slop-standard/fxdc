import { Hono, type Context } from 'hono';
import { TtlCache } from './cache';
import { fetchEmbedData, type EmbedData } from './dcinside';
import { decodeImageToken, encodeImageToken, isAllowedImageUrl, primeImageCache, proxyMedia } from './image-proxy';
import { MAX_EMBED_IMAGES, renderEmbed } from './render';

const ROOT_REDIRECT_URL = 'https://dcinside.com';
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_SIZE = 512;

const embedCache = new TtlCache<EmbedData>({
  ttlMs: CACHE_TTL_MS,
  maxSize: CACHE_MAX_SIZE,
});

const app = new Hono();

app.get('/health', (c) => c.text('ok'));

app.get('/image', async (c) => {
  const url = c.req.query('url');

  if (url === undefined || !isAllowedImageUrl(url)) {
    return c.text('Invalid image URL', 400);
  }

  return serveMedia(c, url);
});

app.get('/i/:token', async (c) => {
  const url = decodeImageToken(c.req.param('token'));

  if (url === null) {
    return c.text('Invalid image URL', 400);
  }

  return serveMedia(c, url);
});

app.get('/v/:token', async (c) => {
  const raw = c.req.param('token');
  const token = raw.endsWith('.mp4') ? raw.slice(0, -4) : raw;
  const url = decodeImageToken(token);

  if (url === null) {
    return c.text('Invalid video URL', 400);
  }

  return serveMedia(c, url, true);
});

async function serveMedia(c: Context, url: string, forceVideo = false): Promise<Response> {
  try {
    return await proxyMedia(url, c.req.header('range') ?? null, forceVideo);
  } catch (error) {
    console.warn('failed to proxy media: url=%s error=%o', url, error);
    return c.text('Failed to fetch media', 502);
  }
}

app.get('/', (c) => c.redirect(ROOT_REDIRECT_URL, 302));

app.get('/board/view/', (c) => boardView(c));
app.get('/board/view', (c) => boardView(c));

async function boardView(c: Context): Promise<Response> {
  const id = c.req.query('id');
  const no = parsePostNo(c.req.query('no'));

  if (id === undefined || no === null) {
    return c.text('Invalid gallery id or post number', 400);
  }

  const targetUrl = `https://gall.dcinside.com/board/view/?id=${encodeURIComponent(id)}&no=${no}`;

  return embedOrRedirect(c, targetUrl, no);
}

app.get('/m/:id/:no{[0-9]+}', (c) => pathArticle(c, 'm'));
app.get('/mgallery/board/view/', (c) => queryArticle(c, 'm'));
app.get('/mgallery/board/view', (c) => queryArticle(c, 'm'));

app.get('/mini/:id/:no{[0-9]+}', (c) => pathArticle(c, 'mini'));
app.get('/mini/board/view/', (c) => queryArticle(c, 'mini'));
app.get('/mini/board/view', (c) => queryArticle(c, 'mini'));

app.get('/person/:id/:no{[0-9]+}', (c) => pathArticle(c, 'person'));
app.get('/person/board/view/', (c) => queryArticle(c, 'person'));
app.get('/person/board/view', (c) => queryArticle(c, 'person'));

type ArticleKind = 'm' | 'mini' | 'person';

function articleUrl(kind: ArticleKind, id: string, no: number): string {
  const path = kind === 'm' ? 'mgallery' : kind;

  return `https://gall.dcinside.com/${path}/board/view/?id=${encodeURIComponent(id)}&no=${no}`;
}

async function pathArticle(c: Context, kind: ArticleKind): Promise<Response> {
  const id = c.req.param('id');
  const no = parsePostNo(c.req.param('no'));

  if (id === undefined || no === null) {
    return c.text('Invalid gallery id or post number', 400);
  }

  return embedOrRedirect(c, articleUrl(kind, id, no), no);
}

async function queryArticle(c: Context, kind: ArticleKind): Promise<Response> {
  const id = c.req.query('id');
  const no = parsePostNo(c.req.query('no'));

  if (id === undefined || no === null) {
    return c.text('Invalid gallery id or post number', 400);
  }

  return embedOrRedirect(c, articleUrl(kind, id, no), no);
}

app.get('/board/lists/', galleryList);
app.get('/board/lists', galleryList);
app.get('/mgallery/board/lists/', galleryList);
app.get('/mini/board/lists/', galleryList);
app.get('/person/board/lists/', galleryList);

async function galleryList(c: Context): Promise<Response> {
  const url = new URL(c.req.url);
  const targetUrl = `https://gall.dcinside.com${url.pathname}${url.search}`;

  return embedOrRedirect(c, targetUrl, null);
}

app.get('/board/:id', mobileGalleryList);
app.get('/mini/:id', mobileGalleryList);

async function mobileGalleryList(c: Context): Promise<Response> {
  const url = new URL(c.req.url);
  const targetUrl = `https://m.dcinside.com${url.pathname}`;

  return embedOrRedirect(c, targetUrl, null);
}

app.get('/board/:id/:no{[0-9]+}', shortOrMobile);
app.get('/:id/:no{[0-9]+}', shortOrMobile);

async function shortOrMobile(c: Context): Promise<Response> {
  const id = c.req.param('id');
  const no = parsePostNo(c.req.param('no'));

  if (id === undefined || no === null) {
    return c.text('Invalid gallery id or post number', 400);
  }

  const targetUrl = `https://m.dcinside.com/board/${encodeURIComponent(id)}/${no}`;

  return embedOrRedirect(c, targetUrl, no);
}

async function embedOrRedirect(c: Context, targetUrl: string, postNo: number | null): Promise<Response> {
  const userAgent = (c.req.header('user-agent') ?? '').toLowerCase();

  if (!userAgent.includes('discordbot')) {
    return c.redirect(targetUrl, 302);
  }

  const requestUrl = new URL(c.req.url);
  const origin = getPublicOrigin(c);
  const canonicalUrl = `${origin}${requestUrl.pathname}${requestUrl.search}`;
  const data = await embedCache.getOrFetch(targetUrl, () =>
    fetchEmbedData(targetUrl, { postNo }),
  );

  const embedImages = data.media
    .filter((media) => media.type === 'image')
    .slice(0, MAX_EMBED_IMAGES)
    .map((media) => media.url);
  const videoUrls = new Set(
    data.media.filter((media) => media.type === 'video').map((media) => media.url),
  );

  for (const image of embedImages) {
    if (isAllowedImageUrl(image)) {
      primeImageCache(image);
    }
  }

  return c.html(
    renderEmbed(data, {
      canonicalUrl,
      proxyImage: (imageUrl) => {
        if (!isAllowedImageUrl(imageUrl)) {
          return imageUrl;
        }

        const token = encodeImageToken(imageUrl);

        return videoUrls.has(imageUrl)
          ? `${origin}/v/${token}.mp4`
          : `${origin}/i/${token}`;
      },
    }),
  );
}

function parsePostNo(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) {
    return null;
  }

  const no = Number(value);

  return Number.isSafeInteger(no) ? no : null;
}

function getPublicOrigin(c: Context): string {
  const url = new URL(c.req.url);
  const host = firstHeaderValue(c.req.header('x-forwarded-host')) ?? url.host;
  const proto =
    cloudflareScheme(c) ??
    firstHeaderValue(c.req.header('x-forwarded-proto')) ??
    url.protocol.slice(0, -1);

  return `${proto}://${host}`;
}

function cloudflareScheme(c: Context): string | undefined {
  const visitor = c.req.header('cf-visitor');

  if (visitor === undefined) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(visitor);

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'scheme' in parsed &&
      typeof parsed.scheme === 'string'
    ) {
      return parsed.scheme;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function firstHeaderValue(value: string | undefined): string | undefined {
  const first = value?.split(',')[0]?.trim();

  return first === undefined || first === '' ? undefined : first;
}

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '0.0.0.0';

export default {
  port,
  hostname,
  fetch: app.fetch,
};
