const MAX_ACTIVE_FETCHES = 32;
const DEFAULT_MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class OutboundBusyError extends Error {
  constructor() {
    super('outbound fetch capacity exhausted');
    this.name = 'OutboundBusyError';
  }
}

export type FetchResult = {
  response: Response;
  url: URL;
};

let activeFetches = 0;

export function acquireOutboundSlot(): () => void {
  if (activeFetches >= MAX_ACTIVE_FETCHES) {
    throw new OutboundBusyError();
  }

  activeFetches += 1;
  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;
    activeFetches -= 1;
  };
}

export async function withOutboundSlot<T>(operation: () => Promise<T>): Promise<T> {
  const release = acquireOutboundSlot();

  try {
    return await operation();
  } finally {
    release();
  }
}

export async function fetchWithRedirects(
  input: string | URL,
  init: RequestInit,
  isAllowedUrl: (url: URL) => boolean,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
): Promise<FetchResult> {
  let current = input instanceof URL ? input : new URL(input);

  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    if (!isAllowedUrl(current)) {
      throw new Error(`disallowed URL: ${current.href}`);
    }

    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, url: current };
    }

    const location = response.headers.get('location');

    if (location === null) {
      return { response, url: current };
    }

    if (redirects === maxRedirects) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('too many redirects');
    }

    const next = new URL(location, current);
    await response.body?.cancel().catch(() => undefined);
    current = next;
  }

  throw new Error('too many redirects');
}

export async function readBodyWithLimit(response: Response, limit: number): Promise<Uint8Array> {
  if (response.body === null) {
    throw new Error('response had no body');
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;

    if (total > limit) {
      throw new Error(`response is too large: ${total} bytes`);
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}
