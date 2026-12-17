# 小宠动作生成服务（tools/web）部署文档

`tools/web` 是自用的动作生成 Web 入口：一次只处理一个动作——上传宠物照片 → 生成该动作参考图 → 生成该动作视频 → 导出 `.pet`（schema 3：`action.json` + `video.mp4`，含默认 trigger、绿幕视频与抠像参数）。桌面端导入时用内置 ffmpeg 在本机完成抠像、抽帧与逐帧 WebP 编码。

本文提供 **Docker 一键部署** 方案，并针对 **宝塔 Linux 面板** 给出完整操作步骤。

---

## 1. 服务说明

### 1.1 访问入口

- 容器内监听 `0.0.0.0:8770`
- Compose 默认只映射到宿主机 `127.0.0.1:8770`
- 通过宝塔/Nginx 反向代理对外提供访问（推荐）

### 1.2 页面流程

```text
选择宠物类型（猫 / 狗）与动作
  → 上传照片
  → 生成当前动作参考图（必要时先生成主参考图）
  → 生成当前动作视频（图生视频 → 循环裁切 → 绿幕视频 + 抠像预览）
  → 导出当前动作 .pet
  → 下载 <species>_<actionId>.pet
```

一个 `.pet` 只包含 `action.json + video.mp4`（schema 3）：`action.json` 中有动作元信息、默认 `trigger`、绿幕视频信息与抠像参数、转码配置 `render`。
服务端不做抠像、转动画 WebP 或逐帧转码；桌面端导入时用内置 ffmpeg 在本机转成 `frames/NNNN.webp` 并写回 `durationsMs` / `frameSize`。
`render.frameSize` / `render.quality` 默认 480px / q80；`trigger` 只在桌面端该触发位为空时作为默认绑定。

### 1.3 目录挂载

Compose 会把以下宿主机目录挂进容器，方便查看产物、备份和迁移：

| 宿主机目录（相对 `tools/web/`） | 容器内路径 | 用途 |
|---|---|---|
| `./data/assets` | `/app/assets` | 参考图、动作素材、中间视频 |
| `./data/packs_dist` | `/app/packs/dist` | 生成的单动作 `.pet` 文件 |
| `./data/sessions` | `/app/tools/web/.sessions` | 用户上传的原始照片 |

> 不挂载也能运行，但容器重建后生成的文件会丢失；建议保留 `./data/` 目录并定期备份。

### 1.4 运行依赖（已打进镜像）

- Python 3.11
- ffmpeg / ffprobe（循环裁切、视频探测、抠像参数探测与棋盘格预览）
- Python 包：Pillow、numpy（参考图生成依赖）

服务端已不再需要 `webp` 工具（`img2webp`/`webpmux`）；`scripts/keyout.sh` 与 `scripts/mkwebp.sh` 仅保留给旧的本地手工流程。

---

## 2. 部署前准备

### 2.1 百炼 / DashScope 凭证

需要准备：

- `BAILIAN_API_KEY`
- `BAILIAN_BASE_URL`（例如 `https://dashscope.aliyuncs.com`）

如果你本机已有 `~/.bailian/config.json`，直接使用其中的 `api_key` 和 `base_url` 即可。服务器需要能够访问百炼 API 与返回的图片/视频下载地址。

### 2.2 服务器要求

- Linux x86_64 / arm64
- 已安装 Docker 与 Docker Compose 插件
- 建议至少 2 核 CPU、2GB 内存、10GB 可用磁盘
- 建议 80/443 端口用于 Nginx 反向代理（直接使用 8770 则需开放该端口）

检查 Docker：

```bash
docker --version
docker compose version
```

### 2.3 部署代码位置

推荐放在宝塔站点常用目录，例如：

```bash
/www/wwwroot/animapet
```

获取代码（二选一）：

```bash
cd /www/wwwroot
git clone <你的仓库地址> animapet
cd animapet
```

或者把项目打包后通过宝塔「文件」上传解压到 `/www/wwwroot/animapet`。

> 部署需要仓库中的 `scripts/`、`prompts/animations.json`、`tools/web/` 等目录；桌面端 `desktop/` 不会打进镜像，但留在仓库里不影响。

---

## 3. 方式一：命令行 Docker Compose 部署（推荐）

### 3.1 配置环境变量

```bash
cd /www/wwwroot/animapet/tools/web
cp .env.example .env
vi .env
```

填写：

```dotenv
BAILIAN_API_KEY=sk-你的真实key
BAILIAN_BASE_URL=https://dashscope.aliyuncs.com
APP_BIND=127.0.0.1
APP_PORT=8770
TZ=Asia/Shanghai
```

`.env` 已加入 `.gitignore`，不会被提交。

### 3.2 构建并启动

```bash
cd /www/wwwroot/animapet/tools/web
docker compose up -d --build
```

首次构建会下载 Debian 基础镜像、apt 依赖和 Python 包，耗时取决于服务器网络。

> 如果服务器访问 Docker Hub 超时，可在 `.env` 中取消注释并配置 `PYTHON_IMAGE` 为可用的镜像源（例如 `docker.m.daocloud.io/library/python:3.11-slim-bookworm`），再重新执行 `docker compose up -d --build`。
>
> 如果 pip 访问 PyPI 较慢，可在 `.env` 中取消注释并配置 `PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple`。

### 3.3 查看状态与日志

```bash
docker compose ps
docker compose logs -f --tail=100
```

健康检查通过后容器状态为 `healthy`。也可以手动检查：

```bash
curl http://127.0.0.1:8770/api/species
```

返回物种 JSON 即表示服务正常。

### 3.4 重启 / 停止 / 更新

```bash
# 重启
docker compose restart

# 停止
docker compose down

# 更新代码后重新构建并启动
cd /www/wwwroot/animapet
git pull
cd tools/web
docker compose up -d --build
```

`./data` 目录不会被 `down` 删除，动作包与生成素材会保留。

---

## 4. 方式二：宝塔 Linux 面板部署

宝塔面板可以通过「Docker 插件 + 终端/计划任务」管理该服务。推荐使用 Compose 方式，下面按面板操作顺序说明。

### 4.1 安装 Docker

在宝塔面板：

1. 打开「软件商店」；
2. 搜索并安装「Docker」插件（或用终端按官方文档安装 Docker Engine + Compose 插件）；
3. 安装完成后在终端确认：

```bash
docker --version
docker compose version
```

如果只安装了旧版 `docker-compose`，把下面命令中的 `docker compose` 换成 `docker-compose` 即可。

### 4.2 上传项目并配置 `.env`

1. 宝塔「文件」进入 `/www/wwwroot`；
2. 上传/解压项目到 `/www/wwwroot/animapet`；
3. 在 `/www/wwwroot/animapet/tools/web` 下复制 `.env.example` 为 `.env`，编辑并填入：
   - `BAILIAN_API_KEY`
   - `BAILIAN_BASE_URL`
4. 建议先保持 `APP_BIND=127.0.0.1`，避免 8770 直接暴露公网。

### 4.3 启动容器

宝塔「终端」执行：

```bash
cd /www/wwwroot/animapet/tools/web
docker compose up -d --build
docker compose ps
```

启动成功后：

- 宝塔 Docker 插件「容器」页面可以看到 `animapet-web`；
- 「日志」可以查看服务日志；
- 宿主机本地访问 `http://127.0.0.1:8770/` 正常。

如果希望先直接通过 `http://服务器IP:8770/` 临时访问：把 `.env` 中 `APP_BIND` 改为 `0.0.0.0`，重新 `docker compose up -d`，并在宝塔「安全」和云厂商安全组放行 8770 端口。**仅建议临时调试，正式使用请走下面的反向代理。**

### 4.4 用宝塔网站反向代理对外访问

推荐用 Nginx 反向代理 + HTTPS + 访问控制：

1. 宝塔「网站」→「添加站点」，创建站点，例如 `pet-gen.example.com`（可只做反向代理，不建数据库/PHP）；
2. 进入该站点「设置」→「反向代理」→「添加反向代理」：
   - 目标 URL：`http://127.0.0.1:8770`
   - 发送域名：`127.0.0.1:8770` 或 `$host`（按宝塔表单默认即可）
3. 在站点「设置」→「SSL」申请/配置证书，开启 HTTPS，可开启「强制 HTTPS」；
4. 在「反向代理」配置或站点配置文件中适当调大上传体积，避免上传手机原图失败：

```nginx
client_max_body_size 30m;
proxy_read_timeout 300s;
proxy_send_timeout 300s;
```

5. **强烈建议加访问控制**（服务本身没有账号鉴权）：
   - 在宝塔站点「访问限制」中开启密码保护 / Basic Auth；或
   - 使用「安全」/ Nginx 配置只允许自己的 IP 访问；或
   - 仅通过 SSH 隧道访问，不公开域名：

```bash
ssh -L 8770:127.0.0.1:8770 user@服务器IP
# 然后本地浏览器打开 http://127.0.0.1:8770/
```

不建议将无鉴权的 8770 端口直接暴露在公网。

### 4.5 宝塔定时任务 / 备份（可选）

在宝塔「计划任务」中添加 Shell 脚本，定期打包备份数据：

```bash
cd /www/wwwroot/animapet/tools/web
tar -czf /www/backup/animapet-web-$(date +%F).tar.gz data .env
```

也可以在宝塔「文件」中定期把 `tools/web/data/packs_dist/*.pet` 下载回本地备用。

---

## 5. 不使用 Compose 的纯 Docker 部署

在仓库根目录执行：

```bash
cd /www/wwwroot/animapet

docker build -f tools/web/Dockerfile -t animapet-web:latest .

mkdir -p tools/web/data/assets tools/web/data/packs_dist tools/web/data/sessions

docker run -d \
  --name animapet-web \
  --restart unless-stopped \
  -p 127.0.0.1:8770:8770 \
  -e BAILIAN_API_KEY='sk-你的key' \
  -e BAILIAN_BASE_URL='https://dashscope.aliyuncs.com' \
  -e TZ=Asia/Shanghai \
  -v "$(pwd)/tools/web/data/assets:/app/assets" \
  -v "$(pwd)/tools/web/data/packs_dist:/app/packs/dist" \
  -v "$(pwd)/tools/web/data/sessions:/app/tools/web/.sessions" \
  animapet-web:latest
```

---

## 6. 本地开发运行（不用 Docker）

```bash
cd /path/to/animapet

# 依赖：python3、ffmpeg/ffprobe、Pillow、numpy（不再需要 img2webp/webpmux）
python3 tools/web/server.py --port 8770

# 或指定环境变量后启动
BAILIAN_API_KEY=sk-xxx \
BAILIAN_BASE_URL=https://dashscope.aliyuncs.com \
python3 tools/web/server.py --port 8770
```

打开 `http://127.0.0.1:8770/`。`~/.bailian/config.json` 方式仍然兼容。

---

## 7. 常见问题排查

### 7.1 启动时报缺少 `BAILIAN_API_KEY`

检查 `tools/web/.env` 是否填写且在 `tools/web` 目录下执行 compose；或者脚本里未找到 `~/.bailian/config.json`（容器内不会自动读取宿主机 home）。两种凭证方式二选一：

- 环境变量：`BAILIAN_API_KEY` + `BAILIAN_BASE_URL`（推荐 Docker 使用）
- 配置文件：容器内 `~/.bailian/config.json`（或设置 `BAILIAN_CONFIG` 指向自定义路径）

### 7.2 视频生成阶段失败

先查看日志：

```bash
docker compose logs -f animapet-web
```

重点检查：

- API Key 是否有效、账户余额/额度是否充足；
- `BAILIAN_BASE_URL` 是否正确；
- 容器能否访问外网并下载百炼返回的素材 URL。

### 7.3 抠像失败或转码失败

服务端只探测抠像参数（`keyColor / similarity / blend`）并写入 `.pet` 内的 `action.json`，实际抠像与逐帧编码发生在桌面端。若桌面端导入报「抠像后主体几乎全透明」，请检查服务端 `detect_key_params` 的取色是否准确（绿幕背景需覆盖左上角 60×60 区域）。

可在容器内自检工具：

```bash
docker compose exec animapet-web bash -lc 'which ffmpeg ffprobe img2webp webpmux; python3 -c "from PIL import features; print(features.check(\"webp\"))"'
```

### 7.4 上传大图 413 或超时

调大 Nginx `client_max_body_size` 和 `proxy_read_timeout`（见 4.4）。

### 7.5 页面一直排队 / 很慢

服务端是单队列串行生成（避免同时打满百炼配额），视频生成与裁切需要数分钟属于正常现象；桌面端导入视频动作包时的本机转码通常在数十秒内完成；查看页面右下角任务日志确认进度。

### 7.6 数据丢失或挂载权限

确认 `tools/web/data/{assets,packs_dist,sessions}` 存在且可写。如果手动改过宿主机目录权限导致容器无法写入，可执行：

```bash
cd /www/wwwroot/animapet/tools/web
mkdir -p data/assets data/packs_dist data/sessions
chmod -R 775 data
docker compose restart
```

---

## 8. 安全与备份提醒

- 服务定位为**自用工具**：没有登录、没有任务隔离、没有并发限流，**不要无鉴权暴露公网**；
- 推荐拓扑：
  ```text
  浏览器 → 宝塔 Nginx(HTTPS + Basic Auth/IP 白名单) → 127.0.0.1:8770 容器
  ```
- 定期备份 `tools/web/data/` 和 `.env`（`.env` 不要提交 git）；
- 生成的 `.pet` 文件下载后可在桌面端通过「动作包 → 导入动作包」或直接双击导入使用，无需在服务器上运行桌面端。
