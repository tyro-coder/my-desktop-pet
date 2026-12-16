# Animapet 自用动作生成服务
#
# 构建上下文必须是仓库根目录（因为服务会调用仓库里的 scripts/ 与 prompts/）：
#   docker build -f tools/web/Dockerfile -t animapet-web:latest .
#
# 说明：
# - 使用 Debian 版 ffmpeg/webp 工具链；Linux 上没有 macOS 的 hevc_videotoolbox，
#   scripts/keyout.sh 会自动改用 PNG RGBA MOV 作为中间产物。
# - 容器内监听 0.0.0.0:8770；对外暴露建议通过 docker-compose 绑定 127.0.0.1，
#   再由宝塔/Nginx 反向代理 + Basic Auth。

# 国内服务器拉取 Docker Hub 困难时，可通过 --build-arg / .env 的 PYTHON_IMAGE 换成镜像源
ARG PYTHON_IMAGE=python:3.11-slim-bookworm
FROM ${PYTHON_IMAGE}

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    TZ=Asia/Shanghai

# ffmpeg/ffprobe: 循环裁切（loopcut）、视频元数据与抠像参数探测、预览生成
# bash/ca-certificates: 脚本运行与 HTTPS 请求
# 不再需要 webp CLI（img2webp/webpmux）：逐帧转码已下沉到桌面端
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        ffmpeg \
        tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 先装 Python 依赖，利用 Docker 层缓存
COPY tools/web/requirements.txt /app/tools/web/requirements.txt
ARG PIP_INDEX_URL=
RUN if [ -n "$PIP_INDEX_URL" ]; then \
        pip install --no-cache-dir -i "$PIP_INDEX_URL" -r /app/tools/web/requirements.txt; \
    else \
        pip install --no-cache-dir -r /app/tools/web/requirements.txt; \
    fi

# 只拷生成服务需要的代码，不把 desktop/ 和本地大素材打进镜像
COPY scripts/ /app/scripts/
COPY prompts/ /app/prompts/
COPY tools/web/server.py /app/tools/web/server.py
COPY tools/web/static/ /app/tools/web/static/

# 运行时可写目录（docker-compose 会挂载到宿主机 ./data/...）
RUN mkdir -p /app/assets /app/packs/dist /app/tools/web/.sessions \
    && chmod +x /app/scripts/*.sh

EXPOSE 8770

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8770/api/species', timeout=3)" || exit 1

CMD ["python3", "-u", "tools/web/server.py", "--host", "0.0.0.0", "--port", "8770"]
