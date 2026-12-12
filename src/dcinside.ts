import { parse, NodeType, type HTMLElement, type Node } from 'node-html-parser';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/158.0.0.0 Safari/537.36';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const FALLBACK_TITLE = '알 수 없음';
const FALLBACK_DESCRIPTION = '유효하지 않은 게시물입니다.';
const GALLERY_HOSTS = ['gall.dcinside.com', 'm.dcinside.com'];
const MEDIA_HOSTS = ['dcinside.co.kr', 'dcinside.com'];
const MAX_VIDEO_CANDIDATES = 3;

export type EmbedMedia = {
  url: string;
  type: 'image' | 'video';
};

export type EmbedData = {
  title: string;
  galleryName: string;
  galleryUrl: string;
  username: string;
  userUrl: string;
  description: string;
  media: EmbedMedia[];
  upvotes: number | null;
  downvotes: number | null;
  views: number | null;
  comments: number | null;
  uploadedAt: number | null;
  unavailable: boolean;
};

export type EmbedTarget = {
  postNo: number | null;
};

export async function fetchEmbedData(url: string, target: EmbedTarget): Promise<EmbedData> {
  try {
    const page = await fetchHtml(url);
    return await parseEmbedData(page.html, page.url, target);
  } catch (error) {
    console.warn('failed to fetch dcinside metadata: url=%s error=%o', url, error);
    return fallbackEmbedData();
  }
}

type FetchedPage = {
  html: string;
  url: string;
};

async function fetchHtml(url: string, referer?: string): Promise<FetchedPage> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml',
      ...(referer === undefined ? {} : { Referer: referer }),
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`dcinside responded with ${response.status}`);
  }

  if (response.body === null) {
    throw new Error('dcinside response had no body');
  }

  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    if (value === undefined) {
      continue;
    }

    total += value.byteLength;

    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      break;
    }

    chunks.push(value);
  }

  return {
    html: new TextDecoder('utf-8').decode(concatChunks(chunks)),
    url: response.url,
  };
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return merged;
}

async function parseEmbedData(
  html: string,
  pageUrl: string,
  target: EmbedTarget,
): Promise<EmbedData> {
  const root = parse(html, { comment: false });
  const meta = collectMeta(root);

  if (
    root.querySelector('.gallview_head') === null &&
    root.querySelector('.write_div') === null &&
    root.querySelector('.title_subject') === null &&
    !meta.has('og:title') &&
    !meta.has('twitter:title')
  ) {
    return fallbackEmbedData();
  }

  const ogTitle = meta.get('og:title') ?? meta.get('twitter:title') ?? FALLBACK_TITLE;
  const { title: titleFromMeta, galleryName: galleryFromMeta } = splitTitleAndGallery(ogTitle);
  const title =
    readText(root, ['.gallview_head .title_subject', '.title_subject']) ?? titleFromMeta;
  const galleryName =
    galleryFromMeta ||
    readText(root, ['.page_head h2 a', '.page_head .fl h2 a', '.page_head h2']) ||
    meta.get('og:site_name') ||
    '';
  const nickname =
    readText(root, ['.gallview_head .nickname', '.gall_writer .nickname']) ?? '';
  const galleryHref = readAttribute(
    root,
    ['.page_head h2 a', '.page_head .fl h2 a'],
    'href',
  );
  const galleryUrl =
    normalizeDcinsideUrl(galleryHref, pageUrl, GALLERY_HOSTS) ??
    galleryUrlFromPage(pageUrl) ??
    '';
  const userUid = readAttribute(root, ['.gallview_head .gall_writer'], 'data-uid');
  const gallogOnclick = readAttribute(
    root,
    ['.gallview_head .writer_nikcon img'],
    'onclick',
  );
  const username = nickname;
  const userUrl =
    userUid === null
      ? parseGallogUrl(gallogOnclick) ?? ''
      : `https://gallog.dcinside.com/${encodeURIComponent(userUid)}`;
  const bodyElement = root.querySelector('.write_div');
  const bodyText =
    bodyElement === null ? null : extractBodyText(bodyElement);
  const description =
    bodyText !== null
      ? bodyText
      : meta.get('og:description') ?? meta.get('twitter:description') ?? '';

  return {
    title,
    galleryName,
    galleryUrl,
    username,
    userUrl,
    description,
    media: await collectMedia(root, pageUrl),
    upvotes: readNumber(root, upvoteSelectors(target.postNo)),
    downvotes: readNumber(root, downvoteSelectors(target.postNo)),
    views: readNumber(root, ['.view_content_wrap .gall_count', '.gall_count']),
    comments: readNumber(root, ['.view_content_wrap .gall_comment', '.gall_comment']),
    uploadedAt: parseUploadedAt(html, root),
    unavailable: false,
  };
}

function splitTitleAndGallery(value: string): { title: string; galleryName: string } {
  const separator = ' - ';
  const index = value.lastIndexOf(separator);

  if (index <= 0) {
    return { title: value.trim(), galleryName: '' };
  }

  return {
    title: value.slice(0, index).trim(),
    galleryName: value.slice(index + separator.length).trim(),
  };
}

function readText(root: HTMLElement, selectors: string[]): string | null {
  for (const selector of selectors) {
    const element = root.querySelector(selector);
    const value = normalizeText(element?.textContent ?? '');

    if (value.length > 0) {
      return value;
    }
  }

  return null;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
]);

function extractBodyText(element: HTMLElement): string {
  const parts: string[] = [];

  const appendNewline = (): void => {
    const last = parts[parts.length - 1];

    if (last !== undefined && !last.endsWith('\n')) {
      parts.push('\n');
    }
  };

  const visit = (node: Node): void => {
    if (node.nodeType === NodeType.TEXT_NODE) {
      parts.push(node.textContent);
      return;
    }

    if (node.nodeType !== NodeType.ELEMENT_NODE) {
      return;
    }

    const elementNode = node as HTMLElement;
    const tag = elementNode.rawTagName?.toUpperCase() ?? '';

    if (tag === 'BR') {
      parts.push('\n');
      return;
    }

    if (tag === 'SCRIPT' || tag === 'STYLE') {
      return;
    }

    if (elementNode.classList.contains('og-div') || elementNode.classList.contains('og-wrap')) {
      return;
    }

    const isBlock = BLOCK_TAGS.has(tag);

    if (isBlock) {
      appendNewline();
    }

    for (const child of elementNode.childNodes) {
      visit(child);
    }

    if (isBlock) {
      appendNewline();
    }
  };

  for (const child of element.childNodes) {
    visit(child);
  }

  return normalizeBodyText(parts.join(''));
}

function normalizeBodyText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readAttribute(
  root: HTMLElement,
  selectors: string[],
  attribute: string,
): string | null {
  for (const selector of selectors) {
    const value = root.querySelector(selector)?.getAttribute(attribute)?.trim();

    if (value !== undefined && value.length > 0) {
      return value;
    }
  }

  return null;
}

function normalizeDcinsideUrl(
  href: string | null,
  base: string,
  hosts: string[],
): string | null {
  if (href === null) {
    return null;
  }

  try {
    const url = new URL(href, base);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }

    if (!hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
      return null;
    }

    url.protocol = 'https:';

    return url.href;
  } catch {
    return null;
  }
}

function galleryUrlFromPage(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    const id = url.searchParams.get('id');

    if (id === null || id.length === 0) {
      return null;
    }

    const prefix = url.pathname.includes('/mgallery/')
      ? 'mgallery'
      : url.pathname.includes('/mini/')
        ? 'mini'
        : url.pathname.includes('/person/')
          ? 'person'
          : 'board';

    return `https://gall.dcinside.com/${prefix}/board/lists/?id=${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

function parseGallogUrl(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const match = value.match(/\/\/gallog\.dcinside\.com\/([A-Za-z0-9_.-]+)/);

  if (match?.[1] === undefined) {
    return null;
  }

  return `https://gallog.dcinside.com/${encodeURIComponent(match[1])}`;
}

function parseUploadedAt(html: string, root: HTMLElement): number | null {
  const published = html.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1];
  const dateTitle = readAttribute(
    root,
    ['.gallview_head .gall_date', '.gall_date'],
    'title',
  );
  const dateText = readText(root, ['.gallview_head .gall_date', '.gall_date']);

  for (const value of [published, dateTitle, dateText]) {
    const timestamp = parseTimestamp(value);

    if (timestamp !== null) {
      return timestamp;
    }
  }

  return null;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const text = value.trim();
  const match = text.match(
    /^(\d{4})[.\-/](\d{2})[.\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/,
  );

  if (match === null) {
    return null;
  }

  const [, year, month, day, hour, minute, second = '0'] = match;
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  const epochMs = hasTimezone
    ? Date.parse(text)
    : Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour) - 9,
        Number(minute),
        Number(second),
      );

  return Number.isFinite(epochMs) ? Math.floor(epochMs / 1000) : null;
}

function fallbackEmbedData(): EmbedData {
  return {
    title: FALLBACK_TITLE,
    galleryName: '',
    galleryUrl: '',
    username: '',
    userUrl: '',
    description: FALLBACK_DESCRIPTION,
    media: [],
    upvotes: null,
    downvotes: null,
    views: null,
    comments: null,
    uploadedAt: null,
    unavailable: true,
  };
}

function collectMeta(root: HTMLElement): Map<string, string> {
  const values = new Map<string, string>();

  for (const element of root.querySelectorAll('meta')) {
    const key = element.getAttribute('property') ?? element.getAttribute('name');
    const content = element.getAttribute('content');

    if (key === undefined || content === undefined) {
      continue;
    }

    if (!values.has(key)) {
      values.set(key, content);
    }
  }

  return values;
}

type MediaCandidate = EmbedMedia | { type: 'movie'; url: string };

async function collectMedia(root: HTMLElement, pageUrl: string): Promise<EmbedMedia[]> {
  const candidates: MediaCandidate[] = [];
  let movieCount = 0;

  for (const element of root.querySelectorAll('.write_div img, .write_div video, .write_div iframe')) {
    const tag = element.rawTagName?.toLowerCase();

    if (tag === 'img') {
      const source = element.getAttribute('data-original') ?? element.getAttribute('src');

      if (source !== undefined && isPostImage(source)) {
        candidates.push({ type: 'image', url: source });
      }

      continue;
    }

    if (tag === 'video') {
      const source =
        element.getAttribute('src') ??
        element.querySelector('source[type="video/mp4"]')?.getAttribute('src') ??
        element.querySelector('source')?.getAttribute('src') ??
        element.getAttribute('data-src');

      if (source !== undefined && isAllowedVideoUrl(source)) {
        candidates.push({ type: 'video', url: source });
      }

      continue;
    }

    if (tag === 'iframe' && movieCount < MAX_VIDEO_CANDIDATES) {
      const source = element.getAttribute('src');

      if (source === undefined) {
        continue;
      }

      try {
        const url = new URL(source, pageUrl);

        if (
          isAllowedGalleryHost(url.hostname) &&
          url.pathname.includes('/board/movie/movie_view')
        ) {
          candidates.push({ type: 'movie', url: url.href });
          movieCount++;
        }
      } catch {
        continue;
      }
    }
  }

  const resolved = await Promise.all(
    candidates.map(async (candidate) => {
      if (candidate.type !== 'movie') {
        return candidate;
      }

      const url = await resolveMovieVideo(candidate.url, pageUrl);

      return url === null ? null : { type: 'video' as const, url };
    }),
  );

  const seen = new Set<string>();
  const media: EmbedMedia[] = [];

  for (const item of resolved) {
    if (item === null || seen.has(item.url)) {
      continue;
    }

    seen.add(item.url);
    media.push(item);
  }

  return media;
}

async function resolveMovieVideo(moviePage: string, referer: string): Promise<string | null> {
  try {
    const page = await fetchHtml(moviePage, referer);
    const movieRoot = parse(page.html, { comment: false });
    const source =
      movieRoot.querySelector('source[type="video/mp4"]')?.getAttribute('src') ??
      movieRoot.querySelector('video')?.getAttribute('src') ??
      movieRoot.querySelector('video')?.getAttribute('data-src');

    if (source === undefined) {
      return null;
    }

    const videoUrl = new URL(source, page.url).href;

    return isAllowedVideoUrl(videoUrl) ? videoUrl : null;
  } catch (error) {
    console.warn('failed to fetch video page: url=%s error=%o', moviePage, error);
    return null;
  }
}

function isAllowedVideoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      isAllowedMediaHost(url.hostname) &&
      !isDcconUrl(value)
    );
  } catch {
    return false;
  }
}

function isDcconUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.hostname.includes('dccon') || url.pathname.toLowerCase().includes('dccon');
  } catch {
    return false;
  }
}

function isAllowedGalleryHost(hostname: string): boolean {
  return GALLERY_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function isAllowedMediaHost(hostname: string): boolean {
  return MEDIA_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function isPostImage(value: string): boolean {
  try {
    const url = new URL(value);

    if (url.protocol !== 'https:' || !isAllowedMediaHost(url.hostname)) {
      return false;
    }

    if (isDcconUrl(value)) {
      return false;
    }

    if (url.hostname.endsWith('nstatic.dcinside.com') || value.includes('loading')) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

function upvoteSelectors(postNo: number | null): string[] {
  if (postNo === null) {
    return ['.up_num'];
  }

  return [`#recommend_view_up_${postNo}`, '.up_num'];
}

function downvoteSelectors(postNo: number | null): string[] {
  if (postNo === null) {
    return ['.down_num'];
  }

  return [`#recommend_view_down_${postNo}`, '.down_num'];
}

function readNumber(root: HTMLElement, selectors: string[]): number | null {
  for (const selector of selectors) {
    const element = root.querySelector(selector);

    if (element === null) {
      continue;
    }

    const value = parseDigits(element.textContent);

    if (value !== null) {
      return value;
    }
  }

  return null;
}

function parseDigits(text: string): number | null {
  const match = text.replaceAll(',', '').match(/\d+/);

  if (match === null || match[0] === undefined) {
    return null;
  }

  return Number(match[0]);
}
