const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 256;
const TTL_MS = 10 * 60 * 1000;

export type ImageData = {
  body: Uint8Array;
  contentType: string;
};

type CacheEntry = ImageData & {
  expiresAt: number;
};

const entries = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<ImageData>>();
let totalBytes = 0;

export async function getOrFetchImage(
  url: string,
  fetcher: () => Promise<ImageData>,
): Promise<ImageData> {
  const cached = get(url);

  if (cached !== undefined) {
    return cached;
  }

  const pending = inflight.get(url);

  if (pending !== undefined) {
    return pending;
  }

  const promise = fetcher()
    .then((image) => {
      set(url, image);
      return image;
    })
    .finally(() => {
      inflight.delete(url);
    });

  inflight.set(url, promise);

  return promise;
}

function get(url: string): ImageData | undefined {
  const entry = entries.get(url);

  if (entry === undefined) {
    return undefined;
  }

  if (entry.expiresAt <= Date.now()) {
    entries.delete(url);
    totalBytes -= entry.body.byteLength;
    return undefined;
  }

  entries.delete(url);
  entries.set(url, entry);

  return entry;
}

function set(url: string, image: ImageData): void {
  const size = image.body.byteLength;

  if (size > MAX_TOTAL_BYTES) {
    return;
  }

  const existing = entries.get(url);

  if (existing !== undefined) {
    entries.delete(url);
    totalBytes -= existing.body.byteLength;
  }

  const now = Date.now();

  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) {
      entries.delete(key);
      totalBytes -= entry.body.byteLength;
    }
  }

  while ((totalBytes + size > MAX_TOTAL_BYTES || entries.size >= MAX_ENTRIES) && entries.size > 0) {
    const oldestKey = entries.keys().next().value;

    if (oldestKey === undefined) {
      break;
    }

    const oldest = entries.get(oldestKey);
    entries.delete(oldestKey);

    if (oldest !== undefined) {
      totalBytes -= oldest.body.byteLength;
    }
  }

  entries.set(url, {
    ...image,
    expiresAt: now + TTL_MS,
  });
  totalBytes += size;
}
