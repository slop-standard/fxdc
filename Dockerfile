# syntax=docker/dockerfile:1

FROM oven/bun:1.4.5-alpine AS install

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

COPY --from=install /app/node_modules ./node_modules
COPY package.json bun.lock ./
COPY src ./src

USER bun

EXPOSE 3000

CMD ["bun", "src/index.ts"]
