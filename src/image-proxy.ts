import { getOrFetchImage, type ImageData } from './image-cache';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/158.0.0.0 Safari/537.36';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const ALLOWED_HOSTS = ['dcinside.co.kr', 'dcinside.com'];
const VIDEO_REFERER = 'https://gall.dcinside.com/';

export function isAllowedImageUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && isAllowedHost(url.hostname);
  } catch {
    return false;
  }
}

export function isVideoUrl(value: string): boolean {
  if (!isAllowedImageUrl(value)) {
    return false;
  }

  const url = new URL(value);

  return (
    url.pathname.toLowerCase().includes('/viewmovie.php') ||
    url.searchParams.get('type')?.toLowerCase() === 'mp4' ||
    /\.(mp4|webm|mov)$/i.test(url.pathname)
  );
}

export function encodeImageToken(url: string): string {
  return Buffer.from(url, 'utf8').toString('base64url');
}

export function decodeImageToken(token: string): string | null {
  if (token.length === 0 || token.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return null;
  }

  try {
    const url = Buffer.from(token, 'base64url').toString('utf8');

    return isAllowedImageUrl(url) ? url : null;
  } catch {
    return null;
  }
}

export async function proxyMedia(
  url: string,
  range: string | null,
  forceVideo = false,
): Promise<Response> {
  if (forceVideo || isVideoUrl(url)) {
    return proxyVideo(url, range);
  }

  return proxyImage(url);
}

export async function proxyImage(url: string): Promise<Response> {
  const image = await getOrFetchImage(url, () => fetchImageData(url));

  return new Response(image.body, {
    headers: {
      'Content-Type': image.contentType,
      'Content-Disposition': 'inline',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function proxyVideo(url: string, range: string | null): Promise<Response> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: VIDEO_REFERER,
      Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'identity',
      ...(range === null ? {} : { Range: range }),
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok || response.body === null) {
    throw new Error(`video host responded with ${response.status}`);
  }

  if (!isAllowedImageUrl(response.url)) {
    throw new Error(`video redirected to a disallowed host: ${response.url}`);
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');

  if (contentLength > MAX_VIDEO_BYTES) {
    throw new Error(`video is too large: ${contentLength} bytes`);
  }

  const upstreamType = response.headers.get('content-type') ?? '';
  const contentType = upstreamType.startsWith('video/') ? upstreamType : 'video/mp4';
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': 'inline',
    'Cache-Control': 'public, max-age=3600',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  });

  for (const name of ['Content-Length', 'Content-Range', 'Last-Modified', 'ETag']) {
    const value = response.headers.get(name);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  return new Response(
    contentLength === 0 ? limitVideoBody(response.body, MAX_VIDEO_BYTES) : response.body,
    {
      status: response.status,
      headers,
    },
  );
}

function limitVideoBody(body: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> {
  let total = 0;

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;

        if (total > limit) {
          controller.error(new Error('video is too large'));
          return;
        }

        controller.enqueue(chunk);
      },
    }),
  );
}

export function primeImageCache(url: string): void {
  getOrFetchImage(url, () => fetchImageData(url)).catch((error: unknown) => {
    console.warn('failed to prefetch image: url=%s error=%o', url, error);
  });
}

async function fetchImageData(url: string): Promise<ImageData> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: 'https://gall.dcinside.com/',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      'Accept-Encoding': 'identity',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`image host responded with ${response.status}`);
  }

  if (!isAllowedImageUrl(response.url)) {
    throw new Error(`image redirected to a disallowed host: ${response.url}`);
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');

  if (contentLength > MAX_IMAGE_BYTES) {
    throw new Error(`image is too large: ${contentLength} bytes`);
  }

  const body = new Uint8Array(await response.arrayBuffer());

  if (body.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(`image is too large: ${body.byteLength} bytes`);
  }

  const contentType =
    detectImageType(body) ?? response.headers.get('content-type') ?? 'application/octet-stream';

  return { body, contentType };
}

function isAllowedHost(hostname: string): boolean {
  return ALLOWED_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

function detectImageType(body: Uint8Array): string | null {
  if (body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) {
    return 'image/jpeg';
  }

  if (body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47) {
    return 'image/png';
  }

  if (body[0] === 0x47 && body[1] === 0x49 && body[2] === 0x46) {
    return 'image/gif';
  }

  if (
    body[0] === 0x52 &&
    body[1] === 0x49 &&
    body[2] === 0x46 &&
    body[3] === 0x46 &&
    body[8] === 0x57 &&
    body[9] === 0x45 &&
    body[10] === 0x42 &&
    body[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}
