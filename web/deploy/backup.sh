#!/usr/bin/env bash
# 备份 MySQL 数据与用户上传文件（refs / frames / videos / test-jobs）
# 用法：./deploy/backup.sh
# 可配置：BACKUP_DIR=./backups  BACKUP_KEEP_DAYS=14
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
DB_FILE="$BACKUP_DIR/mysql-$TS.sql.gz"
UPLOADS_FILE="$BACKUP_DIR/uploads-$TS.tar.gz"

echo "[backup] 导出 MySQL -> $DB_FILE"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T mysql \
  sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction --routines --triggers "$MYSQL_DATABASE"' \
  | gzip > "$DB_FILE"

echo "[backup] 打包 uploads -> $UPLOADS_FILE"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T app \
  tar czf - -C /app/server uploads > "$UPLOADS_FILE"

# 清理过期备份
find "$BACKUP_DIR" -type f \( -name 'mysql-*.sql.gz' -o -name 'uploads-*.tar.gz' \) -mtime +"$BACKUP_KEEP_DAYS" -delete

echo "[backup] 完成："
ls -lh "$DB_FILE" "$UPLOADS_FILE"
echo "[backup] 建议将 backups/ 同步到对象存储或另一台机器保存。"
