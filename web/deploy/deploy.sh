#!/usr/bin/env bash
# 首次部署 / 重新构建并启动生产容器
# 用法：
#   ./deploy/deploy.sh                 # 本地构建镜像并启动 app + mysql
#   WITH_TLS=1 ./deploy/deploy.sh      # 同时启动内置 Caddy（需要 .env.prod 设置 DOMAIN 并放行 80/443）
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-animapet}"

if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE，请先执行：cp .env.prod.example .env.prod 并修改配置" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "未检测到 Docker Compose 插件，请先安装 Docker Engine 与 docker-compose-plugin" >&2
  exit 1
fi

COMPOSE_ARGS=(--env-file "$ENV_FILE" -f "$COMPOSE_FILE")
if [ "${WITH_TLS:-0}" = "1" ]; then
  COMPOSE_ARGS+=(--profile tls)
fi

if [ "${PULL_IMAGE:-0}" = "1" ]; then
  echo "[deploy] 拉取镜像并启动容器..."
  docker compose "${COMPOSE_ARGS[@]}" pull app
  docker compose "${COMPOSE_ARGS[@]}" up -d --no-build
else
  echo "[deploy] 构建并启动容器..."
  docker compose "${COMPOSE_ARGS[@]}" up -d --build
fi

echo "[deploy] 等待 app 健康检查..."
for i in $(seq 1 60); do
  status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
    "$(docker compose "${COMPOSE_ARGS[@]}" ps -q app 2>/dev/null || true)" 2>/dev/null || true)"
  if [ "$status" = "healthy" ]; then
    echo "[deploy] app 已就绪"
    docker compose "${COMPOSE_ARGS[@]}" ps
    echo "[deploy] 首次部署可在日志中查看初始邀请码："
    echo "         docker compose --env-file $ENV_FILE -f $COMPOSE_FILE logs app | grep '初始邀请码'"
    exit 0
  fi
  sleep 2
done

echo "[deploy] app 未在预期时间内就绪，最近日志：" >&2
docker compose "${COMPOSE_ARGS[@]}" logs --tail=120 app >&2 || true
exit 1
