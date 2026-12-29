#!/usr/bin/env bash
# 生产环境更新脚本：拉取代码 / 镜像、重新构建、健康检查
# 常用方式：
#   ./deploy/update.sh                              # 按当前代码本地重新构建并更新
#   PULL_GIT=1 ./deploy/update.sh                   # 先 git pull --ff-only 再构建更新
#   PULL_IMAGE=1 ./deploy/update.sh                 # 使用 .env.prod 的 APP_IMAGE 从镜像仓库拉取更新
#   BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh       # 更新前执行数据库与 uploads 备份
#   WITH_TLS=1 ./deploy/update.sh                   # 同时管理内置 Caddy
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE，请先从 .env.prod.example 创建" >&2
  exit 1
fi

COMPOSE_ARGS=(--env-file "$ENV_FILE" -f "$COMPOSE_FILE")
if [ "${WITH_TLS:-0}" = "1" ]; then
  COMPOSE_ARGS+=(--profile tls)
fi

if [ "${PULL_GIT:-0}" = "1" ]; then
  echo "[update] 拉取代码（git pull --ff-only）..."
  git pull --ff-only
fi

if [ "${BACKUP_BEFORE_UPDATE:-0}" = "1" ]; then
  echo "[update] 更新前备份..."
  ENV_FILE="$ENV_FILE" ./deploy/backup.sh
fi

if [ "${PULL_IMAGE:-0}" = "1" ]; then
  echo "[update] 拉取镜像仓库中的 app 镜像..."
  docker compose "${COMPOSE_ARGS[@]}" pull app
  docker compose "${COMPOSE_ARGS[@]}" up -d --no-build
else
  echo "[update] 本地重新构建并更新容器..."
  docker compose "${COMPOSE_ARGS[@]}" up -d --build
fi

echo "[update] 等待 app 健康检查..."
APP_ID="$(docker compose "${COMPOSE_ARGS[@]}" ps -q app)"
for i in $(seq 1 60); do
  status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$APP_ID" 2>/dev/null || true)"
  if [ "$status" = "healthy" ]; then
    echo "[update] 更新完成，app 已就绪"
    docker compose "${COMPOSE_ARGS[@]}" ps
    exit 0
  fi
  sleep 2
done

echo "[update] 更新后 app 未通过健康检查，最近日志：" >&2
docker compose "${COMPOSE_ARGS[@]}" logs --tail=150 app >&2 || true
exit 1
