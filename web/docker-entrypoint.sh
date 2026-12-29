#!/bin/sh
set -eu

# 容器每次启动先执行幂等的建表 / 结构升级 / 种子写入，再启动服务。
# seed 不会覆盖已存在的管理员密码、动作配置或后台保存的设置。
if [ "${SKIP_SEED:-0}" != "1" ]; then
  echo "[animapet] 检查数据库结构并执行幂等种子..."
  node server/dist/seed.js
fi

exec "$@"
