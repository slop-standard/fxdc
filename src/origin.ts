export function normalizePublicOrigin(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') {
    return null;
  }

  try {
    const url = new URL(value.trim());

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null;
    }

    if (
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== ''
    ) {
      return null;
    }

    return url.origin;
  } catch {
    return null;
  }
}
