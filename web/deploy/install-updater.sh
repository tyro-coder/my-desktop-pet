#!/usr/bin/env bash
# 安装网页一键更新服务（animapet-updater，systemd）
#
# 作用：
#   1. 在宿主机安装 /opt/animapet-updater/updater.py 并注册 animapet-updater.service；
#   2. 通过 Unix Socket（run/updater/updater.sock，挂载到 app 容器）与后台「系统更新」页面通信；
#   3. 自动写入 UPDATER_TOKEN 到 deploy/updater.env 与 .env.prod，并重启 app 容器应用挂载与环境变量。
#
# 用法（请使用拥有仓库与 Docker 权限的部署用户，不要使用 sudo / root）：
#   ./deploy/install-updater.sh
#   UPDATER_WITH_TLS=1 ./deploy/install-updater.sh   # 手动指定是否带内置 Caddy 更新
set -euo pipefail

cd "$(dirname "$0")/.."
REPO_DIR="$(pwd)"
ENV_FILE="${ENV_FILE:-.env.prod}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
UPDATER_ENV="$REPO_DIR/deploy/updater.env"
SOCKET_DIR="$REPO_DIR/run/updater"
SOCKET_NAME="updater.sock"
SOCKET_MOUNT_PATH="/run/animapet-updater/updater.sock"
SERVICE_NAME="animapet-updater"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
INSTALL_DIR="/opt/animapet-updater"
INSTALL_SCRIPT="$INSTALL_DIR/updater.py"

if [ "$(id -u)" = "0" ]; then
  echo "请使用部署用户（例如 ubuntu）执行，不要使用 root / sudo；脚本内部需要时会提示输入 sudo 密码。" >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "缺少 $ENV_FILE，请先按 DEPLOYMENT.md 完成生产环境配置。" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "未找到 python3，请先安装：sudo apt-get update && sudo apt-get install -y python3" >&2
  exit 1
fi
PYTHON_BIN="$(command -v python3)"

if ! command -v git >/dev/null 2>&1; then
  echo "未找到 git，无法自动拉取更新。" >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "未检测到 Docker / Docker Compose 插件，请先完成 Docker 安装。" >&2
  exit 1
fi
if ! docker ps >/dev/null 2>&1; then
  echo "当前用户无法访问 Docker：请确认已加入 docker 组并重新登录（sudo usermod -aG docker \"$USER\"）。" >&2
  exit 1
fi

case "$REPO_DIR" in
  *" "*)
    echo "项目路径包含空格，systemd 配置不便处理：$REPO_DIR" >&2
    exit 1
    ;;
esac

mkdir -p "$SOCKET_DIR"
if [ ! -w "$SOCKET_DIR" ]; then
  echo "无法写入 $SOCKET_DIR，请检查目录所有者：sudo chown -R $(id -un):$(id -gn) \"$SOCKET_DIR\"" >&2
  exit 1
fi
chmod 755 "$SOCKET_DIR"

# 复用已有 token，避免重复安装后容器内旧环境失效
TOKEN=""
if [ -f "$UPDATER_ENV" ]; then
  TOKEN="$(grep -E '^UPDATER_TOKEN=' "$UPDATER_ENV" | tail -n 1 | cut -d= -f2- || true)"
fi
if [ -z "$TOKEN" ]; then
  TOKEN="$("$PYTHON_BIN" -c 'import secrets; print(secrets.token_hex(24))')"
fi

# 自动检测是否使用内置 Caddy（存在 animapet 项目的 caddy 容器即视为启用 tls profile）
WITH_TLS="${UPDATER_WITH_TLS:-}"
if [ -z "$WITH_TLS" ]; then
  if docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" --profile tls ps -a -q caddy 2>/dev/null | grep -q .; then
    WITH_TLS=1
  else
    WITH_TLS=0
  fi
fi
if [ "$WITH_TLS" != "0" ] && [ "$WITH_TLS" != "1" ]; then
  echo "UPDATER_WITH_TLS 只能是 0 或 1" >&2
  exit 1
fi

echo "[updater] 写入 $UPDATER_ENV ..."
"$PYTHON_BIN" - "$UPDATER_ENV" "$REPO_DIR" "$SOCKET_DIR" "$TOKEN" "$WITH_TLS" <<'PY'
import os
import sys

path, repo_dir, socket_dir, token, with_tls = sys.argv[1:6]
content = "\n".join(
    [
        "# 由 deploy/install-updater.sh 生成；请勿提交到仓库",
        f"UPDATER_REPO_DIR={repo_dir}",
        f"UPDATER_SOCKET_DIR={socket_dir}",
        "UPDATER_SOCKET_NAME=updater.sock",
        f"UPDATER_TOKEN={token}",
        f"UPDATER_WITH_TLS={with_tls}",
        f"UPDATER_BACKUP_DIR={repo_dir}/backups",
        "",
    ]
)
with open(path, "w", encoding="utf-8") as handle:
    handle.write(content)
os.chmod(path, 0o600)
PY

echo "[updater] 更新 $ENV_FILE 中的 UPDATER_TOKEN / UPDATER_SOCKET ..."
"$PYTHON_BIN" - "$ENV_FILE" "$TOKEN" "$SOCKET_MOUNT_PATH" <<'PY'
import os
import sys

path, token, socket_path = sys.argv[1:4]
with open(path, "r", encoding="utf-8") as handle:
    lines = handle.read().splitlines()
marker = "# ===== 网页一键更新（由 deploy/install-updater.sh 自动维护）====="
out = [
    line
    for line in lines
    if not line.startswith("UPDATER_TOKEN=")
    and not line.startswith("UPDATER_SOCKET=")
    and line != marker
]
while out and out[-1].strip() == "":
    out.pop()
if out:
    out.append("")
out.extend(
    [
        marker,
        f"UPDATER_SOCKET={socket_path}",
        f"UPDATER_TOKEN={token}",
    ]
)
with open(path, "w", encoding="utf-8") as handle:
    handle.write("\n".join(out) + "\n")
os.chmod(path, 0o600)
PY

echo "[updater] 安装更新服务脚本到 $INSTALL_SCRIPT ..."
sudo install -D -m 755 "$REPO_DIR/deploy/updater.py" "$INSTALL_SCRIPT"

USER_NAME="$(id -un)"
GROUP_NAME="$(id -gn)"
UNIT_TMP="$(mktemp)"
trap 'rm -f "$UNIT_TMP"' EXIT
cat > "$UNIT_TMP" <<EOF
[Unit]
Description=Animapet Web Updater
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Type=simple
User=$USER_NAME
Group=$GROUP_NAME
WorkingDirectory=$REPO_DIR
EnvironmentFile=$UPDATER_ENV
ExecStart=$PYTHON_BIN $INSTALL_SCRIPT
Restart=always
RestartSec=3
KillMode=process

[Install]
WantedBy=multi-user.target
EOF

echo "[updater] 注册并启动 systemd 服务 $SERVICE_NAME ..."
sudo install -m 644 "$UNIT_TMP" "$SERVICE_FILE"
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE_NAME" >/dev/null
sudo systemctl restart "$SERVICE_NAME"

for _ in $(seq 1 30); do
  if [ -S "$SOCKET_DIR/$SOCKET_NAME" ]; then
    break
  fi
  sleep 0.5
done
if [ ! -S "$SOCKET_DIR/$SOCKET_NAME" ]; then
  echo "[updater] 更新服务启动失败，最近日志：" >&2
  sudo journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
  exit 1
fi

echo "[updater] 重新创建 app 容器以应用 Socket 挂载与 UPDATER_TOKEN ..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-build app

echo
echo "网页一键更新服务已安装完成："
echo "  - 后台入口：https://<你的域名>/ops-7k3m/update （管理员登录后可见「系统更新」）"
echo "  - 更新模式：$([ "$WITH_TLS" = "1" ] && echo "包含内置 Caddy（WITH_TLS=1）" || echo "仅 app + mysql（不启用内置 Caddy）")"
echo "  - 服务状态：sudo systemctl status $SERVICE_NAME"
echo "  - 服务日志：sudo journalctl -u $SERVICE_NAME -n 100 --no-pager"
echo "  - 更新日志：$REPO_DIR/backups/updater-last.log"
