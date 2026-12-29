# 小宠 Animapet · Ubuntu Docker 生产部署文档

本文档面向 Ubuntu 22.04 / 24.04 云服务器（2 核 2G 即可起步），使用 Docker Compose 部署：

- `mysql`：MySQL 8.4，数据保存在命名卷 `mysql_data`，不暴露公网端口；
- `app`：Node.js 服务，内置前端构建产物、`sharp`、`ffmpeg / ffprobe`，只绑定 `127.0.0.1:8787`；
- `caddy`（可选）：自动申请 Let's Encrypt HTTPS 证书；
- 命名卷 `uploads_data`：保存用户参考图、首帧、生成视频与后台测试产物；
- 后台保存的所有配置（百炼 API Key、统一公共提示词、按物种维护的物种公共提示词、积分配置、物种、动作、兑换码等）都在 MySQL 中持久化；腾讯云 COS 密钥与存储桶配置通过 `.env.prod` 环境变量注入。升级时会自动为 `species` 表补充物种公共提示词列并回填默认模板（不会覆盖已修改内容）。

容器启动时会自动执行幂等的建表、数据结构升级与 `seed`（不会覆盖已有管理员密码、动作设置与后台配置），无需手动导入 SQL。

---

## 1. 服务器准备

### 1.1 系统要求

- Ubuntu 22.04 / 24.04，建议 2 核 2G 内存（2G 内存建议配置至少 1G swap）；
- 磁盘建议 20GB 以上；
- 安全组 / 防火墙放行：
  - `22`（SSH）
  - `80`、`443`（使用内置 Caddy 自动 HTTPS 或宿主机 Nginx 时）
  - 不要放行 `3306`、`8787` 到公网；
- 一个解析到服务器公网 IP 的域名（A 记录）：**`www.xiaochong.fun`**（需在域名 DNS 中添加 A 记录指向服务器公网 IP；如需同时使用根域名 `xiaochong.fun`，也需单独解析或配置跳转）。

### 1.2 安装 Docker Engine 与 Compose 插件

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
# 退出 SSH 重新登录，使 docker 组权限生效
```

验证：

```bash
docker version
docker compose version
```

> 如果服务器访问 Docker Hub 较慢或超时，可以在 `/etc/docker/daemon.json` 配置腾讯云/云厂商提供的镜像加速地址后执行 `sudo systemctl restart docker`；也可以在有网络的本机构建镜像后 `docker save` 上传服务器 `docker load`。

### 1.3 建议配置 swap（2G 内存机器）

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

---

## 2. 拉取/上传应用代码（首次部署从 Git + SSH Key 拉取）

推荐目录：`/opt/animapet/web`。

```bash
sudo mkdir -p /opt/animapet
sudo chown -R "$USER":"$USER" /opt/animapet
```

### 方式一：通过 SSH Key 从 GitHub 拉取（推荐，服务器只读部署密钥即可）

首次部署需要在 Ubuntu 服务器上生成 SSH Key，并把公钥添加到 GitHub。

#### 步骤 1：在服务器生成 SSH Key

在服务器上以部署用户（例如 `ubuntu`，不要用 `sudo`）执行：

```bash
mkdir -p ~/.ssh
chmod 700 ~/.ssh

# 如果已有 ~/.ssh/id_ed25519 或 id_rsa，可跳过生成，直接使用已有公钥
ssh-keygen -t ed25519 -C "animapet-server-deploy" -f ~/.ssh/id_ed25519 -N ""

# 查看并复制公钥（整行以 ssh-ed25519 开头）
cat ~/.ssh/id_ed25519.pub
```

> 生成时 `-N ""` 表示不设置密钥口令，方便自动 `git pull` / 更新脚本。请妥善保管服务器私钥 `~/.ssh/id_ed25519`，不要发给别人或提交到仓库。

#### 步骤 2：把公钥添加到 GitHub

二选一即可：

- **方式 A：仓库 Deploy Key（推荐，只给当前仓库只读权限）**  
  打开 GitHub 仓库 → `Settings` → `Deploy keys` → `Add deploy key`  
  - Title 填 `animapet-server`  
  - Key 粘贴刚复制的 `cat ~/.ssh/id_ed25519.pub` 整行内容  
  - 首次只做拉取部署，不需要勾选 `Allow write access`

- **方式 B：GitHub 账号 SSH Key**  
  打开 GitHub 个人头像 → `Settings` → `SSH and GPG keys` → `New SSH key`  
  - Title 填 `animapet-server`  
  - Key 粘贴服务器公钥

#### 步骤 3：在服务器验证 SSH 连接

```bash
ssh -T git@github.com
# 首次连接会提示 Are you sure you want to continue connecting?
# 输入 yes 回车
```

看到类似输出即成功：

```text
Hi <你的GitHub用户名>! You've successfully authenticated, but GitHub does not provide shell access.
```

如果提示 `Permission denied (publickey)`，检查公钥是否完整粘贴、并可用以下命令查看调试信息：

```bash
ssh -vT git@github.com
```

如服务器存在多个 SSH Key，可在 `~/.ssh/config` 指定使用该 Key：

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  HostName github.com
  User git
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
```

#### 步骤 4：拉取代码

仓库地址使用 SSH 格式（不是 `https://`）：

```bash
git clone -b release git@github.com:tyro-coder/my-desktop-pet.git /opt/animapet
cd /opt/animapet/web
```

如果 `/opt/animapet` 已经存在且非空，请先确认内容是否可以清理，或 clone 到其他空目录：

```bash
ls -la /opt/animapet
```

后续更新时，同一个部署用户需要保留 `~/.ssh/id_ed25519`，这样 `PULL_GIT=1 ./deploy/update.sh` 才能免密执行 `git pull --ff-only`：

```bash
cd /opt/animapet/web
PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh
# 使用内置 Caddy 时：
WITH_TLS=1 PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh
```

> 如果使用 `sudo`、root 或 systemd 定时任务执行更新脚本，请把 SSH Key 放在对应运行用户的 `~/.ssh/` 下，或配置到该用户的 ssh config 中。

### 方式二：本地 rsync 上传（不经过 Git，不需要在服务器安装 Node.js）

```bash
# 在本地项目根目录执行
rsync -avz --delete \
  --exclude node_modules --exclude client/dist --exclude server/dist \
  --exclude server/uploads --exclude server/fixtures --exclude .env \
  web/ ubuntu@<服务器IP>:/opt/animapet/web/
```

确认以下文件存在：

```bash
cd /opt/animapet/web
ls Dockerfile docker-compose.prod.yml docker-entrypoint.sh
ls client/public/demo/cat-source.jpg client/public/demo/dog-source.jpg
```

---

## 3. 配置生产环境变量

```bash
cd /opt/animapet/web
cp .env.prod.example .env.prod
chmod 600 .env.prod
vim .env.prod
```

关键配置说明：

| 变量 | 说明 |
| --- | --- |
| `DOMAIN` | 域名，例如 `www.xiaochong.fun`；启用内置 Caddy 时必填 |
| `APP_IMAGE` | 本地构建可保持 `animapet-web:latest`；使用镜像仓库时填 `ghcr.io/用户名/animapet-web:版本` |
| `APP_PORT` | 宿主机回环端口，默认 `8787`，只监听 `127.0.0.1` |
| `COOKIE_SECURE` | HTTPS 生产环境设置 `1`；仅用 HTTP/IP 测试时暂时设置 `0` |
| `TRUST_PROXY` | 位于 Caddy / Nginx 后面设置 `1` |
| `MYSQL_ROOT_PASSWORD` / `MYSQL_PASSWORD` | 改成强密码，避免特殊字符 `$` 导致 Compose 变量插值问题 |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 首次初始化管理员账号，务必修改密码 |
| `BOOTSTRAP_INVITE_CODE` | 可选，留空则随机生成初始邀请码 |
| `MEDIA_CONCURRENCY` | 2 核 2G 建议保持 `1` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | 腾讯云 COS 密钥，建议使用仅授权该存储桶的子账号密钥 |
| `COS_REGION` / `COS_BUCKET` / `COS_PREFIX` | 存储桶地域、名称与对象路径前缀（默认 `animapet/`） |
| `COS_ENDPOINT` / `COS_PROTOCOL` | 腾讯云公有云保持留空 / `https`；仅私有化或测试环境自定义 |

> 百炼 API Key **不放在 `.env.prod`**：部署后登录隐藏后台，在「百炼与公共提示词」页面保存，Key 只保存在数据库 `settings` 表中。
>
> 后台「系统更新」需要的 `UPDATER_SOCKET` / `UPDATER_TOKEN` 已包含在 `.env.prod.example` 中，由 `./deploy/install-updater.sh` 自动写入并重新创建 app 容器，无需手工填写（见 8.5 节）。

---

## 4. 首次部署

### 方式 A：使用内置 Caddy 自动 HTTPS（推荐，需域名解析与 80/443 放行）

```bash
cd /opt/animapet/web
WITH_TLS=1 ./deploy/deploy.sh
```

等价命令：

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml --profile tls up -d --build
```

首次启动会自动：

1. 启动 MySQL 并等待健康检查通过；
2. 构建 Node 镜像（含前端、后端、ffmpeg）；
3. 运行 `seed` 初始化数据库/管理员/初始邀请码/示例动作；
4. 启动应用与 Caddy，Caddy 自动申请 HTTPS 证书。

### 方式 B：宿主机 Nginx 反向代理

```bash
cd /opt/animapet/web
./deploy/deploy.sh
```

然后在宿主机配置 Nginx：

```bash
sudo apt-get install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/animapet
sudo ln -sf /etc/nginx/sites-available/animapet /etc/nginx/sites-enabled/animapet
# 修改 server_name 为你的域名
sudo certbot --nginx -d www.xiaochong.fun
sudo nginx -t && sudo systemctl reload nginx
```

`.env.prod` 保持 `COOKIE_SECURE=1`、`TRUST_PROXY=1`。

---

## 5. 首次初始化与检查

```bash
cd /opt/animapet/web

# 容器状态：mysql / app（以及 caddy）应为 healthy / running
docker compose --env-file .env.prod -f docker-compose.prod.yml ps

# 查看启动日志，获取初始邀请码与管理员初始化信息
docker compose --env-file .env.prod -f docker-compose.prod.yml logs app | grep -E "初始邀请码|管理员|种子数据"

# 健康检查
curl -fsS http://127.0.0.1:8787/api/health
# 如果启用了 Caddy：
curl -fsS https://你的域名/api/health

# 确认容器内 ffmpeg / ffprobe 可用
docker compose --env-file .env.prod -f docker-compose.prod.yml exec app ffmpeg -version | head -1
docker compose --env-file .env.prod -f docker-compose.prod.yml exec app ffprobe -version | head -1
```

初始化后台：

1. 打开 `https://你的域名/ops-7k3m`；
2. 使用 `.env.prod` 中的 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录；
3. 右上角下拉菜单修改管理员密码；
4. 进入「百炼」页面填写并保存 API Key，确认：
   - 模型 `qwen-image-2.1-turbo` / `wan2.6-i2v-flash`（图片模型使用原生透明背景输出首帧，旧库默认 `wan2.6-image` 会在升级时自动迁移一次）
   - 分辨率 `720P`
   - 视频时长 `6` 秒
   - 音频关闭、提示词扩写关闭、水印关闭；
5. 进入「积分配置」确认首帧 4 / 视频 16 / 注册赠送 4，按需保存并同步到全部动作；
6. 进入「下载」页面管理 Mac / Windows 安装包：
   - 推荐直接上传安装包文件（dmg / pkg / msi / exe / zip 等，单个最大 500MB），系统会存入 COS 并生成永久稳定下载地址 `/api/downloads/releases/:id/file`；
   - 也可以填写外部下载链接；
   - 上传过程中会临时使用容器内 `uploads_data` 卷的磁盘空间，上传完成后自动清理临时文件；
7. 如需新增物种或调整动作，在后台「物种」「动作管理」中操作。

> **COS 配置需要在首次部署前写入 `.env.prod`**：设置 `COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_REGION`、`COS_BUCKET`、`COS_PREFIX`（腾讯云公有云 `COS_ENDPOINT` 留空、`COS_PROTOCOL=https`），然后重新执行 `./deploy/update.sh` 使环境变量生效。配置后用户参考图、首帧、视频、后台测试产物与最终 `.pet` 动作包都会写入 COS；前台图片 / 视频通过 302 跳转到 COS 签名地址，`.pet` 通过签名直链下载，不需要额外配置 CORS。未配置时回退本地 `uploads` 卷（仅建议开发环境）。建议存储桶设为**私有读写**，子账号仅授予该存储桶 `GetObject / PutObject / DeleteObject` 权限。

> 初始邀请码只用于第一个普通用户注册；如日志被清理，可在后台「邀请码」页面查看或生成系统邀请码。

---

## 6. 日常运维

### 常用命令

```bash
cd /opt/animapet/web
ENV_FILE=.env.prod
COMPOSE_FILE=docker-compose.prod.yml

# 查看状态
docker compose --env-file $ENV_FILE -f $COMPOSE_FILE ps

# 查看日志
docker compose --env-file $ENV_FILE -f $COMPOSE_FILE logs -f --tail=200 app

# 重启应用（不删除数据）
docker compose --env-file $ENV_FILE -f $COMPOSE_FILE restart app

# 修改 .env.prod 后重建应用容器
docker compose --env-file $ENV_FILE -f $COMPOSE_FILE up -d app

# 查看资源占用
docker stats
```

### 停止与清理

```bash
# 停止但保留数据卷
docker compose --env-file .env.prod -f docker-compose.prod.yml down

# 警告：绝对不要在正式环境执行下面命令！-v 会删除 MySQL 与上传文件
# docker compose --env-file .env.prod -f docker-compose.prod.yml down -v
```

### 日志与磁盘

Compose 已配置日志轮转（json-file 限制大小和份数），可定期清理旧镜像：

```bash
docker image prune -f
```

---

## 7. 数据备份与恢复

### 手动备份

```bash
cd /opt/animapet/web
./deploy/backup.sh
```

备份产物在 `backups/`：

- `mysql-YYYYMMDD-HHMMSS.sql.gz`：数据库（包含后台配置、用户、积分、兑换码、动作等）
- `uploads-YYYYMMDD-HHMMSS.tar.gz`：本地回退 / 临时目录中的文件

配置腾讯云 COS 后，用户上传与生成产物（参考图、首帧、视频、`.pet` 动作包）保存在 COS 存储桶中；请在腾讯云 COS 控制台为存储桶开启版本控制或配置跨地域复制 / COS 备份，并注意业务数据（数据库 + COS 对象）需要一起备份。建议把 `backups/` 定时同步到另一台存储。

### 定时自动备份（每天凌晨 3 点）

```bash
crontab -e
```

加入：

```cron
0 3 * * * cd /opt/animapet/web && mkdir -p backups && BACKUP_KEEP_DAYS=14 ./deploy/backup.sh >> ./backups/backup.log 2>&1
```

### 恢复备份

```bash
cd /opt/animapet/web

# 1. 恢复数据库（先停止 app，避免写入）
docker compose --env-file .env.prod -f docker-compose.prod.yml stop app
gunzip -c backups/mysql-YYYYMMDD-HHMMSS.sql.gz | \
  docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T mysql \
  sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot "$MYSQL_DATABASE"'

# 2. 恢复上传文件
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T app \
  tar xzf - -C /app/server < backups/uploads-YYYYMMDD-HHMMSS.tar.gz

# 3. 启动
docker compose --env-file .env.prod -f docker-compose.prod.yml start app
```

---

## 8. 后续发布与更新

### 8.1 发布约定

- 建议每次发布打 Git 标签：`web-v1.0.0`、`web-v1.1.0`；
- 镜像标签使用不可变版本号（如 `web-v1.0.0`），不要只依赖 `latest`；
- 更新前先备份（`BACKUP_BEFORE_UPDATE=1`）；
- 更新后检查 `/api/health` 与关键页面；
- 回滚 = 切回上一版本镜像/代码后重新 `up -d`；数据库结构升级均为向后兼容的幂等 `ALTER`，应用启动时自动执行；
- 重建或重启应用容器时，数据库中的未完成视频任务会由后端 `resumePendingGenerations` 自动恢复轮询；正在进行中的短任务可能有几秒中断。

### 8.2 方式一：服务器本地构建更新（最简单）

适合代码直接部署到服务器、访问 Docker Hub 较慢或不想维护镜像仓库的场景。

```bash
cd /opt/animapet/web

# 日常发布：先备份，再 git pull，重新构建并更新
BACKUP_BEFORE_UPDATE=1 PULL_GIT=1 ./deploy/update.sh

# 如果使用内置 Caddy：
WITH_TLS=1 BACKUP_BEFORE_UPDATE=1 PULL_GIT=1 ./deploy/update.sh
```

脚本会执行：

1. 可选 `git pull --ff-only`；
2. 可选数据库与 uploads 备份；
3. `docker compose up -d --build` 重新构建并替换 app 容器；
4. 等待 `app` 健康检查通过，失败则输出日志并返回非零退出码。

> 因为镜像构建包含 `npm ci`，首次构建需要访问 npm 源；建议在服务器网络正常时执行，或改用下一节的镜像仓库方式。

### 8.3 方式二：GitHub Actions 构建镜像 + 服务器拉取（推荐长期自动化）

仓库中已提供工作流模板：`web/deploy/github-actions-web.yml`。

1. 复制到仓库根目录：

```bash
mkdir -p .github/workflows
cp web/deploy/github-actions-web.yml .github/workflows/web-docker.yml
```

2. 推送标签触发构建，镜像会推送到 GHCR（`ghcr.io/<owner>/animapet-web:<tag>`）：

```bash
git tag web-v1.0.0
git push origin web-v1.0.0
```

3. 服务器登录 GHCR（在 GitHub 生成有 `read:packages` 权限的 PAT）：

```bash
echo "<PAT>" | docker login ghcr.io -u <github用户名> --password-stdin
```

4. 修改 `.env.prod`：

```dotenv
APP_IMAGE=ghcr.io/<owner>/animapet-web:web-v1.0.0
```

5. 拉取镜像并更新（不会重新构建）：

```bash
cd /opt/animapet/web
BACKUP_BEFORE_UPDATE=1 PULL_IMAGE=1 ./deploy/update.sh
# 使用内置 Caddy 时：
WITH_TLS=1 BACKUP_BEFORE_UPDATE=1 PULL_IMAGE=1 ./deploy/update.sh
```

6. 回滚：把 `.env.prod` 的 `APP_IMAGE` 改回上一版本标签，再执行：

```bash
PULL_IMAGE=1 ./deploy/update.sh
```

### 8.4 自动化更新策略建议

- **生产推荐**：GitHub Actions 构建版本标签镜像 → 在 Actions 中增加一个 SSH Deploy job，或由服务器定时检查 `.env.prod` 中指定的版本标签并执行 `PULL_IMAGE=1 ./deploy/update.sh`；生产环境不要无条件自动追 `latest`。
- **测试/低风险环境**：可以用 `APP_IMAGE=...:latest`，服务器 crontab 定时执行：

```cron
*/10 * * * * cd /opt/animapet/web && flock -n /tmp/animapet-update.lock env WITH_TLS=1 PULL_IMAGE=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh >> ./backups/update.log 2>&1
```

- 如果希望在 GitHub Actions 中自动 SSH 部署，可在工作流构建推送后增加 SSH 步骤（例如 `appleboy/ssh-action`），执行：

```bash
cd /opt/animapet/web && \
APP_IMAGE=ghcr.io/<owner>/animapet-web:${TAG} PULL_IMAGE=1 WITH_TLS=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh
```

需要配置服务器 SSH 私钥、主机、用户等 Secrets。

### 8.5 方式三：后台网页一键更新（最简单，无需 SSH）

除命令行脚本外，平台还提供后台「系统更新」页面：管理员登录隐藏后台 `/ops-7k3m` →「系统更新」，即可在浏览器中点击「检查更新」与「立即更新」，自动完成：

1. `git fetch --prune` 检查当前分支是否落后远程；
2. 点击「立即更新」后由宿主机更新服务执行 `deploy/update.sh`（`git pull --ff-only` → 可选备份 MySQL 与 uploads → `docker compose up -d --build` → 等待健康检查）；
3. 页面展示当前分支 / commit、更新状态与最近一次更新日志尾部（完整日志保存在 `backups/updater-last.log`）。

**工作原理**：`deploy/install-updater.sh` 会在宿主机安装 `animapet-updater` systemd 服务（Python 3 标准库，仅监听 `run/updater/updater.sock`），app 容器通过 Compose 挂载该目录到 `/run/animapet-updater` 并携带 `UPDATER_TOKEN` 调用它。更新服务运行在宿主机上，因此 app 容器重建期间更新任务不会中断；token 与配置文件权限均为 `600`，后台接口仍要求管理员会话。

#### 安装步骤（首次启用）

先确认服务器已经部署包含本功能的代码（若尚未更新，先执行一次手动更新）：

```bash
cd /opt/animapet/web
PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh
# 使用内置 Caddy 时：
WITH_TLS=1 PULL_GIT=1 BACKUP_BEFORE_UPDATE=1 ./deploy/update.sh
```

然后以**部署用户**（例如 `ubuntu`，不要用 `sudo` / root，需要该用户已有仓库权限、Docker 权限和免密 `git pull` 的 SSH Key）执行：

```bash
cd /opt/animapet/web
./deploy/install-updater.sh
```

脚本会自动完成：

- 复制 `deploy/updater.py` 到 `/opt/animapet-updater/updater.py` 并注册 `/etc/systemd/system/animapet-updater.service`（需要 sudo 时会在终端提示输入密码）；
- 生成随机 `UPDATER_TOKEN`，写入 `deploy/updater.env`（600）与 `.env.prod`（600）；
- 自动检测是否存在内置 Caddy 容器，决定更新时是否使用 `WITH_TLS=1`（也可用 `UPDATER_WITH_TLS=1 ./deploy/install-updater.sh` 手动指定）；
- 启动 `animapet-updater.service`，并重新创建 app 容器使新的环境变量与 Socket 挂载生效。

完成后登录后台：

```text
https://www.xiaochong.fun/ops-7k3m/update
```

点击「刷新状态」应能看到当前分支、commit 与提交信息；之后每次发布新代码，只需要在页面点击「检查更新」→「立即更新」。

#### 日常查看与排查

```bash
sudo systemctl status animapet-updater
sudo systemctl restart animapet-updater          # 修改 deploy/updater.env 或升级更新服务脚本后
sudo journalctl -u animapet-updater -n 100 --no-pager
tail -f /opt/animapet/web/backups/updater-last.log
```

> 更新失败时页面会保留完整日志；常见原因与手动 `update.sh` 相同（git 无法快进、服务器工作区有未提交修改、网络无法访问 npm/Docker Hub、磁盘空间不足等）。修复后重新点击「立即更新」即可；如需回滚，可登录服务器 `git log` 找到上一版本后 `git reset --hard <commit>` 并执行 `./deploy/update.sh`。更新服务脚本本身有更新时，重新执行 `./deploy/install-updater.sh` 即可。

---

## 9. 常见问题排查

| 现象 | 排查方式 |
| --- | --- |
| 部署时报 `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock` | 当前用户未加入 `docker` 组：执行 `sudo usermod -aG docker "$USER"`，退出 SSH 重新登录（或执行 `newgrp docker`）后运行 `docker ps` 验证，再执行 `WITH_TLS=1 ./deploy/deploy.sh`；不要用 `chmod 777` 放宽 socket 权限 |
| `app` 一直不 healthy | `docker compose --env-file .env.prod -f docker-compose.prod.yml logs --tail=150 app`；常见为 `.env.prod` 密码含 `$` 被插值、MySQL 未初始化完成、示例图片缺失 |
| 视频生成失败 / ffmpeg 缺失 | `docker compose ... exec app ffmpeg -version`；镜像已内置 ffmpeg 与 libx264/libvpx-vp9 |
| 浏览器登录后仍像未登录 | HTTPS 下确认 `COOKIE_SECURE=1`；只走 HTTP 测试时改为 `0`；反代后 `TRUST_PROXY=1` |
| 上传照片 / 安装包报 413 | 宿主机 Nginx 增加 `client_max_body_size 600m;`（后台安装包上传上限 500MB）；内置 Caddy 默认无此问题 |
| Caddy 申请证书失败 | 确认域名 A 记录指向服务器、安全组放行 80/443、`.env.prod` 的 `DOMAIN` 正确；查看 `docker compose ... logs caddy` |
| 内存不足 / 处理变慢 | 确认 `MEDIA_CONCURRENCY=1`；2G 内存加 swap；查看 `docker stats`；避免同时触发多路视频后处理 |
| 无法访问后台配置 | 隐藏后台地址为 `/ops-7k3m`；公开页面不会出现入口，属正常设计 |
| 忘记初始邀请码 | `docker compose ... logs app | grep 初始邀请码`，或在后台「邀请码」页面查看/生成系统邀请码 |
| 需要看数据库 | `docker compose ... exec mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u"$MYSQL_USER" "$MYSQL_DATABASE"'` |
| 后台「系统更新」提示尚未安装更新服务 | 在服务器项目目录执行 `./deploy/install-updater.sh`（部署用户，非 root），然后刷新页面；确认 `.env.prod` 中已写入 `UPDATER_TOKEN` 且 `docker compose ... ps` 中 app 已重建 |
| 网页更新提示「已有更新任务正在进行」 | 等待日志结束或执行 `sudo systemctl restart animapet-updater` 后刷新；仍在运行时查看 `backups/updater-last.log` 与 `docker compose ... ps` |
| 网页更新失败 / 卡住 | 查看页面日志与 `backups/updater-last.log`，或 `sudo journalctl -u animapet-updater -n 100 --no-pager`；若服务器工作区有未提交修改，先清理后再更新；app 未 healthy 时用 `docker compose ... logs --tail=150 app` 排查 |

---

## 10. 安全清单

- `.env.prod` 权限设为 `600`，不要提交 Git、不要发到聊天记录；
- 公网只开放 `22/80/443`，MySQL 与应用端口仅在 Docker 内网/回环地址；
- 首次登录后台后立即修改管理员密码；
- 定期备份数据库与 `uploads_data`，备份同步到 COS / 异地存储；
- 百炼 API Key 只在后台「百炼」页面维护，接口仅返回脱敏值，不写入前端或仓库；
- 腾讯云 COS SecretId / SecretKey 只写入服务器 `.env.prod`（权限 `600`），不要提交 Git 或写入示例文件；建议使用仅授权该存储桶的子账号密钥；
- COS 存储桶建议保持私有读写；
- 定期更新基础镜像（`docker compose ... pull` 后重建）与 Ubuntu 安全补丁。
