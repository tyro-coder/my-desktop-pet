# ---------- 构建阶段：安装依赖并编译前后端 ----------
FROM node:22-bookworm-slim AS build

WORKDIR /app

# 先复制 lockfile 以复用 Docker 层缓存
COPY server/package.json server/package-lock.json ./server/
COPY client/package.json client/package-lock.json ./client/
RUN npm --prefix server ci --no-audit --no-fund \
 && npm --prefix client ci --no-audit --no-fund

COPY server ./server
COPY client ./client

RUN npm --prefix server run build \
 && npm --prefix client run build \
 && npm --prefix server prune --omit=dev --no-audit --no-fund

# ---------- 运行阶段：仅保留生产依赖、构建产物与 ffmpeg ----------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=8787 \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe

# 视频后处理需要 ffmpeg / ffprobe（含 libx264、libvpx-vp9、chromakey、despill）
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates tar \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/server/package.json /app/server/package.json
COPY --from=build /app/server/node_modules /app/server/node_modules
COPY --from=build /app/server/dist /app/server/dist
COPY --from=build /app/client/dist /app/client/dist

# 验证码 / 后台动作测试仅需要示例参考照片（用户生成由百炼实际完成）
COPY --from=build /app/client/public/demo/cat-source.jpg /app/client/public/demo/cat-source.jpg
COPY --from=build /app/client/public/demo/dog-source.jpg /app/client/public/demo/dog-source.jpg

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /app/server/uploads/refs /app/server/uploads/frames \
      /app/server/uploads/videos /app/server/uploads/test-jobs \
      /app/server/fixtures/source \
 && touch /app/server/uploads/.keep \
 && chown -R node:node /app

USER node

EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=8 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server/dist/index.js"]
