import type { EmbedData } from './dcinside';

const DESCRIPTION_LIMIT = 4096;
const COMPONENT_LIMIT_BYTES = 3000;
const THEME_COLOR = '#3B468F';
const COMPONENT_ACCENT_COLOR = Number.parseInt(THEME_COLOR.slice(1), 16);
export const MAX_EMBED_IMAGES = 5;

export type RenderOptions = {
  canonicalUrl: string;
  proxyImage: (url: string) => string;
};

export function renderEmbed(data: EmbedData, options: RenderOptions): string {
  const stats = [
    data.upvotes === null ? null : `개념 ${data.upvotes}`,
    data.downvotes === null ? null : `비추 ${data.downvotes}`,
    data.views === null ? null : `조회 ${data.views}`,
    data.comments === null ? null : `댓글 ${data.comments}`,
  ].filter((value): value is string => value !== null);

  const bodyDescription = truncate(data.description.trim(), DESCRIPTION_LIMIT);
  const statsText = stats.join(' · ');
  const description = [bodyDescription, statsText]
    .filter((value) => value.length > 0)
    .join('\n\n');
  const galleryName = data.galleryName.trim();
  const username = data.username.trim();
  const galleryPart =
    galleryName.length === 0
      ? ''
      : data.galleryUrl.length > 0
        ? `[${escapeMarkdown(galleryName)}](${data.galleryUrl})`
        : escapeMarkdown(galleryName);
  const userPart =
    username.length === 0
      ? ''
      : data.userUrl.length > 0
        ? `[${escapeMarkdown(username)}](${data.userUrl})`
        : escapeMarkdown(username);
  const attributionMarkdown = [galleryPart, userPart]
    .filter((value) => value.length > 0)
    .join('의 ');
  const attribution = truncate(
    [galleryName, username].filter((value) => value.length > 0).join('의 '),
    256,
  );

  const title = truncate(data.title.trim() || '디시인사이드', 256);
  const proxiedMedia = data.media.slice(0, MAX_EMBED_IMAGES).map((media) => ({
    ...media,
    url: options.proxyImage(media.url),
  }));
  const proxiedImages = proxiedMedia.filter((media) => media.type === 'image');
  const proxiedVideos = proxiedMedia.filter((media) => media.type === 'video');
  const baseImages = data.unavailable ? [] : proxiedMedia.map((media) => media.url);
  const component = buildComponentEmbed(
    title,
    data.unavailable ? '' : attributionMarkdown,
    bodyDescription,
    data.unavailable ? '' : statsText,
    baseImages,
    data.unavailable ? null : data.uploadedAt,
    data.unavailable ? 'bold' : 'heading',
  );
  const images = component.images;
  const canonicalUrl = escapeHtml(options.canonicalUrl);
  const primaryImage = proxiedImages[0]?.url;
  const imageTags = [
    ...proxiedImages.map((image) => `<meta property="og:image" content="${escapeHtml(image.url)}">`),
    ...(primaryImage === undefined
      ? []
      : [`<meta name="twitter:image" content="${escapeHtml(primaryImage)}">`]),
    ...(proxiedVideos[0] === undefined
      ? []
      : [
          `<meta property="og:video" content="${escapeHtml(proxiedVideos[0].url)}">`,
          '<meta property="og:video:type" content="video/mp4">',
        ]),
  ];

  const metaTags = [
    `<meta name="theme-color" content="${THEME_COLOR}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:url" content="${canonicalUrl}">`,
    ...(attribution.length > 0
      ? [`<meta property="og:site_name" content="${escapeHtml(attribution)}">`]
      : []),
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    ...imageTags,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
  ];

  const debugTags = [
    `<meta name="fxdc:gallery" content="${escapeHtml(data.galleryName)}">`,
    `<meta name="fxdc:gallery_url" content="${escapeHtml(data.galleryUrl)}">`,
    `<meta name="fxdc:username" content="${escapeHtml(data.username)}">`,
    `<meta name="fxdc:user_url" content="${escapeHtml(data.userUrl)}">`,
    `<meta name="fxdc:upvotes" content="${numberOrEmpty(data.upvotes)}">`,
    `<meta name="fxdc:downvotes" content="${numberOrEmpty(data.downvotes)}">`,
    `<meta name="fxdc:views" content="${numberOrEmpty(data.views)}">`,
    `<meta name="fxdc:comments" content="${numberOrEmpty(data.comments)}">`,
    `<meta name="fxdc:uploaded_at" content="${numberOrEmpty(data.uploadedAt)}">`,
    ...images.map((image) => `<meta name="fxdc:image" content="${escapeHtml(image)}">`),
  ];

  const componentTag = `<script id="discord:component-embed" type="application/json">${component.json}</script>`;

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="canonical" href="${canonicalUrl}">
    <title>${escapeHtml(title)}</title>
    ${componentTag}
    ${metaTags.join('\n    ')}
    ${debugTags.join('\n    ')}
  </head>
  <body></body>
</html>`;
}

type ComponentEmbed = {
  json: string;
  images: string[];
};

function buildComponentEmbed(
  title: string,
  attribution: string,
  description: string,
  statsText: string,
  images: string[],
  uploadedAt: number | null,
  titleStyle: 'heading' | 'bold' = 'heading',
): ComponentEmbed {
  let selectedImages = [...images];
  let selectedDescription = description;
  let selectedTitle = title;

  const build = (imgs: string[], text: string, body: string): string => {
    const header = [
      attribution.length > 0 ? { type: 10, content: `**${attribution}**` } : null,
      {
        type: 10,
        content:
          titleStyle === 'bold'
            ? `**${escapeMarkdown(text)}**`
            : `## ${escapeMarkdown(text)}`,
      },
      statsText.length > 0 ? { type: 10, content: `-# ${statsText}` } : null,
    ].filter((component): component is { type: number; content: string } => component !== null);
    const components = [
      ...header,
      ...(body.length > 0 ? [{ type: 10, content: body }] : []),
      ...(imgs.length > 0
        ? [
            {
              type: 12,
              items: imgs.map((url) => ({ media: { url } })),
            },
          ]
        : []),
      ...(uploadedAt === null
        ? []
        : [
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: `-# 작성 <t:${uploadedAt}:f>` },
          ]),
    ];
    const payload = {
      component: {
        type: 17,
        accent_color: COMPONENT_ACCENT_COLOR,
        components,
      },
    };

    return JSON.stringify(payload).replaceAll('<', '\\u003c');
  };

  let json = build(selectedImages, selectedTitle, selectedDescription);

  if (byteLength(json) > COMPONENT_LIMIT_BYTES) {
    selectedDescription = '';
    json = build(selectedImages, selectedTitle, selectedDescription);
  }

  while (byteLength(json) > COMPONENT_LIMIT_BYTES && selectedTitle.length > 40) {
    selectedTitle = selectedTitle.slice(0, Math.floor(selectedTitle.length * 0.8));
    json = build(selectedImages, selectedTitle, selectedDescription);
  }

  while (byteLength(json) > COMPONENT_LIMIT_BYTES && selectedImages.length > 1) {
    selectedImages = selectedImages.slice(0, -1);
    json = build(selectedImages, selectedTitle, selectedDescription);
  }

  while (byteLength(json) > COMPONENT_LIMIT_BYTES && selectedTitle.length > 1) {
    selectedTitle = selectedTitle.slice(0, Math.floor(selectedTitle.length * 0.8));
    json = build(selectedImages, selectedTitle, selectedDescription);
  }

  if (selectedDescription.length === 0 && description.length > 0) {
    let candidate = truncate(description, 600);

    while (candidate.length > 0) {
      const candidateJson = build(selectedImages, selectedTitle, candidate);

      if (byteLength(candidateJson) <= COMPONENT_LIMIT_BYTES) {
        selectedDescription = candidate;
        json = candidateJson;
        break;
      }

      candidate = candidate.slice(0, Math.floor(candidate.length * 0.7));
    }
  }

  return { json, images: selectedImages };
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function numberOrEmpty(value: number | null): string {
  return value === null ? '' : String(value);
}

function truncate(value: string, limit: number): string {
  if (value.length <= limit) {
    return value;
  }

  return `${value.slice(0, limit - 1)}…`;
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\*_~`|>\[\]#])/g, '\\$1');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
